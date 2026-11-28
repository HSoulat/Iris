"""Keycloak admin adapter tests with an httpx MockTransport at the outbound boundary."""

import asyncio
import functools
import json

import httpx
import pytest
from fastapi import FastAPI

from identity.keycloak_admin import (
    EmailUpdateResult,
    KeycloakAdminClient,
    KeycloakAdminSettings,
)
from identity.security_setup import configure_security

BASE = "https://keycloak.test"
SUBJECT = "11111111-1111-1111-1111-111111111111"


def sync(test):
    """Run an async test with asyncio.run (no async pytest plugin in this service)."""

    @functools.wraps(test)
    def wrapper(*args, **kwargs):
        return asyncio.run(test(*args, **kwargs))

    return wrapper


def settings() -> KeycloakAdminSettings:
    return KeycloakAdminSettings(
        base_url=BASE, realm="iris", client_id="iris-identity-admin", client_secret="fake-secret"
    )


def make_client(handler, clock=None) -> KeycloakAdminClient:
    http = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    if clock is None:
        return KeycloakAdminClient(settings(), http)
    return KeycloakAdminClient(settings(), http, clock=clock)


class Recorder:
    def __init__(self, put_statuses=(204,), expires_in=300):
        self.token_calls = 0
        self.puts: list[httpx.Request] = []
        self.put_statuses = list(put_statuses)
        self.expires_in = expires_in

    def __call__(self, request: httpx.Request) -> httpx.Response:
        if request.url.path == "/realms/iris/protocol/openid-connect/token":
            self.token_calls += 1
            form = dict(x.split("=") for x in request.content.decode().split("&"))
            assert form["grant_type"] == "client_credentials"
            assert form["client_id"] == "iris-identity-admin"
            return httpx.Response(
                200,
                json={"access_token": f"tok{self.token_calls}", "expires_in": self.expires_in},
            )
        self.puts.append(request)
        status = self.put_statuses.pop(0) if len(self.put_statuses) > 1 else self.put_statuses[0]
        return httpx.Response(status)


@sync
async def test_update_email_puts_user_with_verified_email() -> None:
    rec = Recorder()
    result = await make_client(rec).update_email(SUBJECT, "new@example.org")
    assert result is EmailUpdateResult.UPDATED
    put = rec.puts[0]
    assert put.method == "PUT"
    assert put.url.path == f"/admin/realms/iris/users/{SUBJECT}"
    assert put.headers["authorization"] == "Bearer tok1"
    assert json.loads(put.content) == {"email": "new@example.org", "emailVerified": True}


@sync
async def test_token_is_reused_until_near_expiry() -> None:
    now = [1000.0]
    rec = Recorder(expires_in=300)
    client = make_client(rec, clock=lambda: now[0])
    await client.update_email(SUBJECT, "a@example.org")
    now[0] += 100
    await client.update_email(SUBJECT, "b@example.org")
    assert rec.token_calls == 1
    now[0] += 190  # 290 s in, inside the safety margin
    await client.update_email(SUBJECT, "c@example.org")
    assert rec.token_calls == 2


@sync
async def test_401_refetches_token_once_and_retries() -> None:
    rec = Recorder(put_statuses=(401, 204))
    result = await make_client(rec).update_email(SUBJECT, "a@example.org")
    assert result is EmailUpdateResult.UPDATED
    assert rec.token_calls == 2
    assert len(rec.puts) == 2
    assert rec.puts[1].headers["authorization"] == "Bearer tok2"


@sync
async def test_repeated_401_is_service_unavailable() -> None:
    rec = Recorder(put_statuses=(401,))
    result = await make_client(rec).update_email(SUBJECT, "a@example.org")
    assert result is EmailUpdateResult.SERVICE_UNAVAILABLE
    assert len(rec.puts) == 2


@sync
async def test_409_is_address_unavailable() -> None:
    result = await make_client(Recorder(put_statuses=(409,))).update_email(SUBJECT, "a@example.org")
    assert result is EmailUpdateResult.ADDRESS_UNAVAILABLE


@pytest.mark.parametrize("status", [500, 502, 503, 404, 400])
@sync
async def test_server_or_unexpected_status_is_service_unavailable(status: int) -> None:
    result = await make_client(Recorder(put_statuses=(status,))).update_email(
        SUBJECT, "a@example.org"
    )
    assert result is EmailUpdateResult.SERVICE_UNAVAILABLE


@sync
async def test_timeout_and_network_error_are_service_unavailable() -> None:
    for exc in (httpx.ReadTimeout("slow"), httpx.ConnectError("down")):

        def handler(request: httpx.Request, exc=exc) -> httpx.Response:
            raise exc

        result = await make_client(handler).update_email(SUBJECT, "a@example.org")
        assert result is EmailUpdateResult.SERVICE_UNAVAILABLE


@sync
async def test_token_failure_is_service_unavailable() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(401, json={"error": "unauthorized_client"})

    result = await make_client(handler).update_email(SUBJECT, "a@example.org")
    assert result is EmailUpdateResult.SERVICE_UNAVAILABLE


@sync
async def test_logs_do_not_contain_email_or_token(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level("DEBUG")
    await make_client(Recorder()).update_email(SUBJECT, "private@example.org")
    text = caplog.text
    assert "private@example.org" not in text
    assert "tok1" not in text
    assert "fake-secret" not in text


def test_settings_unconfigured_is_none(monkeypatch: pytest.MonkeyPatch) -> None:
    for name in ("BASE_URL", "REALM", "CLIENT_ID", "CLIENT_SECRET"):
        monkeypatch.delenv(f"KEYCLOAK_ADMIN_{name}", raising=False)
    assert KeycloakAdminSettings.from_environment() is None


def test_settings_partial_raises(monkeypatch: pytest.MonkeyPatch) -> None:
    for name in ("REALM", "CLIENT_ID", "CLIENT_SECRET"):
        monkeypatch.delenv(f"KEYCLOAK_ADMIN_{name}", raising=False)
    monkeypatch.setenv("KEYCLOAK_ADMIN_BASE_URL", BASE)
    with pytest.raises(ValueError):
        KeycloakAdminSettings.from_environment()


@pytest.mark.parametrize("environment", ["staging", "production", "unknown", ""])
def test_settings_require_https(monkeypatch: pytest.MonkeyPatch, environment: str) -> None:
    monkeypatch.setenv("IRIS_ENV", environment)
    with pytest.raises(ValueError):
        KeycloakAdminSettings("http://kc", "iris", "c", "s")


@pytest.mark.parametrize("environment", ["development", "test"])
def test_settings_allow_cluster_internal_http_in_development(
    monkeypatch: pytest.MonkeyPatch, environment: str
) -> None:
    # Feature 014: the k3s test deploy reaches Keycloak over the in-cluster HTTP service.
    monkeypatch.setenv("IRIS_ENV", environment)
    settings = KeycloakAdminSettings("http://kc:8080", "iris", "c", "s")
    assert settings.base_url == "http://kc:8080"


def test_configure_security_wires_adapter_or_none(monkeypatch: pytest.MonkeyPatch) -> None:
    for name in ("BASE_URL", "REALM", "CLIENT_ID", "CLIENT_SECRET"):
        monkeypatch.delenv(f"KEYCLOAK_ADMIN_{name}", raising=False)
    app = FastAPI()
    configure_security(app, httpx.AsyncClient())
    assert app.state.keycloak_admin is None
    monkeypatch.setenv("KEYCLOAK_ADMIN_BASE_URL", BASE)
    monkeypatch.setenv("KEYCLOAK_ADMIN_REALM", "iris")
    monkeypatch.setenv("KEYCLOAK_ADMIN_CLIENT_ID", "iris-identity-admin")
    monkeypatch.setenv("KEYCLOAK_ADMIN_CLIENT_SECRET", "fake-secret")
    app2 = FastAPI()
    configure_security(app2, httpx.AsyncClient())
    assert isinstance(app2.state.keycloak_admin, KeycloakAdminClient)


def _staff_grant_handler(calls: list[tuple[str, str, object]]):
    def handler(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        body = (
            json.loads(request.content) if request.content and not path.endswith("/token") else None
        )
        calls.append((request.method, path, body))
        if path.endswith("/token"):
            return httpx.Response(200, json={"access_token": "t", "expires_in": 300})
        if path.endswith("/roles/iris-staff"):
            return httpx.Response(200, json={"id": "r1", "name": "iris-staff"})
        if request.method == "GET":
            return httpx.Response(200, json={"id": SUBJECT, "requiredActions": ["VERIFY_EMAIL"]})
        return httpx.Response(204)

    return handler


@sync
async def test_grant_staff_role_adds_required_actions_by_default(monkeypatch) -> None:
    monkeypatch.delenv("IRIS_MFA_OPTIONAL", raising=False)
    calls: list[tuple[str, str, object]] = []
    assert await make_client(_staff_grant_handler(calls)).grant_staff_role(SUBJECT) is True
    puts = [body for method, _, body in calls if method == "PUT"]
    assert puts == [
        {"requiredActions": ["VERIFY_EMAIL", "CONFIGURE_TOTP", "CONFIGURE_RECOVERY_AUTHN_CODES"]}
    ]


@sync
async def test_grant_staff_role_skips_required_actions_when_mfa_optional(monkeypatch) -> None:
    monkeypatch.setenv("IRIS_ENV", "development")
    monkeypatch.setenv("IRIS_MFA_OPTIONAL", "true")
    calls: list[tuple[str, str, object]] = []
    assert await make_client(_staff_grant_handler(calls)).grant_staff_role(SUBJECT) is True
    assert any(m == "POST" and p.endswith("/role-mappings/realm") for m, p, _ in calls)
    assert not [c for c in calls if c[0] == "PUT"]
