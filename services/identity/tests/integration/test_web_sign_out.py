"""Feature 014 (T011): ``DELETE /auth/web-session`` ends the Iris and the provider session.

The real ``KeycloakAdminClient`` runs on an httpx MockTransport. The implementation (T016)
adds ``KeycloakAdminClient.end_user_session(sid: str) -> bool`` (True when Keycloak answered
2xx or 404, False on any other status, timeout, network, or token failure; never raises) and
the route calls it best-effort through ``app.state.keycloak_admin``, after revoking the Iris
session. A failure increments ``identity.observability.provider_sign_out_failures`` (a
``prometheus_client.Counter`` without labels) and is logged; the answer stays ``204``.
Audit event ``auth.web_sign_out`` carries ``providerSessionEnded`` (bool). A session without
``provider_session_id`` makes no Keycloak call (``providerSessionEnded: false``).
"""

import asyncio
import logging
from collections.abc import Iterator
from pathlib import Path

import httpx
import pytest
from fixtures.identity_api import add_web_session, identity_api, migrated_url
from sqlalchemy import select

from identity import observability
from identity.auth.web_sessions import SESSION_COOKIE_NAME
from identity.keycloak_admin import KeycloakAdminClient, KeycloakAdminSettings
from identity.main import app
from identity.models.accounts import ApplicationSession, SecurityAuditEvent

BASE = "https://keycloak.test"
SID = "kc-sid-77"


@pytest.fixture
def database_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url("sqlite", tmp_path, monkeypatch)


class Keycloak:
    """Token endpoint plus the session delete endpoint; ``delete_outcome`` scripts the result."""

    def __init__(self, delete_outcome: int | Exception = 204) -> None:
        self.delete_outcome = delete_outcome
        self.deletes: list[httpx.Request] = []

    def handler(self, request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/protocol/openid-connect/token"):
            return httpx.Response(200, json={"access_token": "admin-token", "expires_in": 300})
        if request.method == "DELETE":
            self.deletes.append(request)
            if isinstance(self.delete_outcome, Exception):
                raise self.delete_outcome
            return httpx.Response(self.delete_outcome)
        return httpx.Response(404)

    def client(self) -> KeycloakAdminClient:
        settings = KeycloakAdminSettings(
            base_url=BASE, realm="iris", client_id="iris-identity-admin", client_secret="fake"
        )
        return KeycloakAdminClient(
            settings, httpx.AsyncClient(transport=httpx.MockTransport(self.handler))
        )


def _failures() -> float:
    return observability.provider_sign_out_failures._value.get()


async def _setup(harness, keycloak: Keycloak, *, sid: str | None = SID):
    app.state.keycloak_admin = keycloak.client()
    user_id = await harness.add_user("student@example.org", ("student",))
    web = await add_web_session(harness.sessions, user_id)
    async with harness.sessions() as session, session.begin():
        (await session.get(ApplicationSession, web.id)).provider_session_id = sid
    return user_id, web


def run(database_url, scenario) -> None:
    async def main() -> None:
        async with identity_api(database_url) as harness:
            await scenario(harness)

    asyncio.run(main())


async def _sign_out_event(harness) -> SecurityAuditEvent:
    async with harness.sessions() as session:
        return await session.scalar(
            select(SecurityAuditEvent).where(SecurityAuditEvent.event_type == "auth.web_sign_out")
        )


def test_sign_out_revokes_the_session_and_ends_the_provider_session(database_url) -> None:
    async def scenario(harness) -> None:
        keycloak = Keycloak()
        user_id, web = await _setup(harness, keycloak)
        harness.client.cookies.set(SESSION_COOKIE_NAME, web.cookie)
        before = _failures()

        response = await harness.client.delete(
            "/api/v1/auth/web-session", headers={"X-CSRF-Token": web.csrf}
        )

        assert response.status_code == 204
        (delete,) = keycloak.deletes
        assert delete.url.path == f"/admin/realms/iris/sessions/{SID}"
        assert delete.headers["authorization"] == "Bearer admin-token"
        async with harness.sessions() as session:
            assert (await session.get(ApplicationSession, web.id)).revoked_at is not None
        event = await _sign_out_event(harness)
        assert event.subject_user_id == user_id
        assert event.event_metadata["providerSessionEnded"] is True
        assert _failures() == before

        # A second tab still holding the cookie is refused.
        again = await harness.client.get("/api/v1/me")
        assert again.status_code == 401
        csrf = await harness.client.delete(
            "/api/v1/auth/web-session", headers={"X-CSRF-Token": web.csrf}
        )
        assert csrf.status_code in {401, 403}

    run(database_url, scenario)


@pytest.mark.parametrize(
    "outcome", [500, 403, httpx.ReadTimeout("timed out"), httpx.ConnectError("down")]
)
def test_provider_failure_still_signs_out_logs_and_counts(
    database_url, caplog: pytest.LogCaptureFixture, outcome
) -> None:
    async def scenario(harness) -> None:
        keycloak = Keycloak(delete_outcome=outcome)
        _, web = await _setup(harness, keycloak)
        harness.client.cookies.set(SESSION_COOKIE_NAME, web.cookie)
        before = _failures()

        with caplog.at_level(logging.WARNING):
            response = await harness.client.delete(
                "/api/v1/auth/web-session", headers={"X-CSRF-Token": web.csrf}
            )

        assert response.status_code == 204
        async with harness.sessions() as session:
            assert (await session.get(ApplicationSession, web.id)).revoked_at is not None
        assert _failures() == before + 1
        assert (await _sign_out_event(harness)).event_metadata["providerSessionEnded"] is False
        assert any(r.levelno >= logging.WARNING for r in caplog.records)
        assert "admin-token" not in caplog.text

    run(database_url, scenario)


def test_session_without_provider_session_id_makes_no_provider_call(database_url) -> None:
    async def scenario(harness) -> None:
        keycloak = Keycloak()
        _, web = await _setup(harness, keycloak, sid=None)
        harness.client.cookies.set(SESSION_COOKIE_NAME, web.cookie)

        response = await harness.client.delete(
            "/api/v1/auth/web-session", headers={"X-CSRF-Token": web.csrf}
        )

        assert response.status_code == 204
        assert keycloak.deletes == []
        assert (await _sign_out_event(harness)).event_metadata["providerSessionEnded"] is False

    run(database_url, scenario)


def test_end_user_session_treats_404_as_already_ended() -> None:
    async def scenario() -> None:
        keycloak = Keycloak(delete_outcome=404)
        assert await keycloak.client().end_user_session(SID) is True
        assert len(keycloak.deletes) == 1

    asyncio.run(scenario())
