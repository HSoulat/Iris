"""Feature 014 (T009): web sign-in start and callback against a fake OIDC provider.

The provider sits at the outbound HTTP boundary (``tests/fixtures/fake_oidc.py``: httpx
MockTransport for discovery, token endpoint, and JWKS); the real ``OIDCTokenVerifier`` checks
JWTs signed by a test RSA key. Names the implementation must follow (T013-T015):

- ``identity.auth.oidc.OIDCWebClient`` and ``ProviderUnavailable`` (see fake_oidc docstring),
  installed on ``app.state.oidc_web_client``; each outbound call passes ``timeout=5``.
- ``identity.auth.web_sign_in.AUTH_COOKIE_NAME == "__Host-iris_auth"`` (see T008 module for
  the helper functions) and ``identity.models.accounts.AuthorizationRequest`` rows.
- Audit events ``auth.web_sign_in.succeeded`` (metadata ``mfa``: bool, subject = the user) and
  ``auth.web_sign_in.failed`` (metadata ``error``: the problem code; the key must not contain
  "code", which ``redact`` would drop). No email, token, or code in metadata.
- Failures are ``302`` to ``/sign-in?error=<code>[&returnTo=<returnTo>]``.
"""

import asyncio
import logging
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path

import httpx
import pytest
from fixtures.fake_oidc import (
    AUTH_COOKIE_NAME,
    AUTHORIZATION_ENDPOINT,
    CLIENT_ID,
    ISSUER,
    JWKS_URI,
    REDIRECT_URI,
    TOKEN_ENDPOINT,
    FakeProvider,
    callback,
    cookie_value,
    is_cleared,
    location_error,
    set_cookie_header,
    start_sign_in,
    web_sign_in_env,
)
from fixtures.identity_api import identity_api, migrated_url
from sqlalchemy import func, select

from identity.auth.web_sessions import SESSION_COOKIE_NAME, credential_digest
from identity.auth.web_sign_in import digest
from identity.models.accounts import (
    ApplicationSession,
    AuthorizationRequest,
    SecurityAuditEvent,
    User,
)

RECOVERY_CODE_AMR = "recovery"  # confirmed by spike S1
CODE = "fake-authorization-code"


@pytest.fixture
def database_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url("sqlite", tmp_path, monkeypatch)


def run(database_url, monkeypatch, scenario, provider: FakeProvider | None = None):
    provider = provider or FakeProvider()

    async def main() -> None:
        async with identity_api(database_url) as harness:
            with web_sign_in_env(provider, monkeypatch):
                await scenario(harness, provider)

    asyncio.run(main())


async def _user(harness, role: str = "student", *, disabled: bool = False) -> tuple:
    user_id = await harness.add_user(f"{role}-{id(harness)}@example.org", (role,))
    subject = f"sub-{user_id}"
    if disabled:
        async with harness.sessions() as session, session.begin():
            (await session.get(User, user_id)).status = "disabled"
    return user_id, subject


async def _events(harness, event_type: str) -> list[SecurityAuditEvent]:
    async with harness.sessions() as session:
        return list(
            await session.scalars(
                select(SecurityAuditEvent).where(SecurityAuditEvent.event_type == event_type)
            )
        )


async def _session_for(harness, response: httpx.Response) -> ApplicationSession:
    cookie = cookie_value(response, SESSION_COOKIE_NAME)
    assert cookie, "no session cookie"
    async with harness.sessions() as session:
        return await session.scalar(
            select(ApplicationSession).where(
                ApplicationSession.credential_digest == credential_digest(cookie)
            )
        )


async def _count(harness, model) -> int:
    async with harness.sessions() as session:
        return await session.scalar(select(func.count()).select_from(model))


def _assert_no_store(response: httpx.Response) -> None:
    assert response.headers["cache-control"] == "no-store"
    assert response.headers["referrer-policy"] == "no-referrer"


def test_start_redirects_to_the_provider_and_stores_a_digested_request(
    database_url, monkeypatch
) -> None:
    async def scenario(harness, provider) -> None:
        started = await start_sign_in(harness.client, provider, return_to="/bookings")
        response = started.response
        assert response.headers["location"].startswith(AUTHORIZATION_ENDPOINT + "?")
        params = started.params
        assert params["response_type"] == "code"
        assert params["client_id"] == CLIENT_ID
        assert params["redirect_uri"] == REDIRECT_URI
        assert params["scope"] == "openid email profile"
        assert params["code_challenge_method"] == "S256"
        assert "prompt" not in params and "max_age" not in params
        _assert_no_store(response)

        cookie = set_cookie_header(response, AUTH_COOKIE_NAME)
        assert cookie and started.binding
        for attribute in ("Secure", "HttpOnly", "SameSite=lax", "Path=/", "Max-Age=600"):
            assert attribute.lower() in cookie.lower()
        assert "domain" not in cookie.lower()

        async with harness.sessions() as session:
            row = await session.scalar(select(AuthorizationRequest))
        assert row.state_digest == digest(started.state) != started.state
        assert row.binding_digest == digest(started.binding)
        assert row.nonce == params["nonce"]
        assert 43 <= len(row.code_verifier) <= 128
        assert (row.mode, row.return_to, row.session_id) == ("sign-in", "/bookings", None)
        expires = row.expires_at.replace(tzinfo=UTC)
        assert (
            timedelta(minutes=9) < expires - datetime.now(UTC) <= timedelta(minutes=10, seconds=5)
        )

    run(database_url, monkeypatch, scenario)


def test_student_success_creates_session_and_redirects_to_return_target(
    database_url, monkeypatch
) -> None:
    async def scenario(harness, provider) -> None:
        user_id, subject = await _user(harness)
        started = await start_sign_in(harness.client, provider, return_to="/bookings?tab=past")
        provider.claims = {"sub": subject, "sid": "kc-sid-1", "amr": ["pwd"]}

        response = await callback(harness.client, code=CODE, state=started.state)

        assert response.status_code == 302
        assert response.headers["location"] == "/bookings?tab=past"
        _assert_no_store(response)
        cookie = set_cookie_header(response, SESSION_COOKIE_NAME)
        for attribute in ("Secure", "HttpOnly", "SameSite=lax", "Path=/"):
            assert attribute.lower() in cookie.lower()
        assert is_cleared(response, AUTH_COOKIE_NAME)
        app_session = await _session_for(harness, response)
        assert (app_session.user_id, app_session.session_type) == (user_id, "web")
        assert app_session.mfa_authenticated_at is None
        assert await _count(harness, AuthorizationRequest) == 0
        # The token endpoint got the code, the verifier, and the secret (checked by the fake).
        assert len(provider.calls_to(TOKEN_ENDPOINT)) == 1
        (event,) = await _events(harness, "auth.web_sign_in.succeeded")
        assert event.subject_user_id == user_id
        assert event.event_metadata["mfa"] is False

    run(database_url, monkeypatch, scenario)


@pytest.mark.parametrize(
    ("amr", "mfa"),
    [
        (["otp"], True),
        ([RECOVERY_CODE_AMR], True),
        (["pwd", "otp"], True),
        ([], False),
        (["pwd"], False),
        (None, False),
    ],
)
def test_staff_second_factor_comes_from_amr_and_sid_is_stored(
    database_url, monkeypatch, amr, mfa
) -> None:
    async def scenario(harness, provider) -> None:
        user_id, subject = await _user(harness, "professor")
        started = await start_sign_in(harness.client, provider)
        provider.claims = {"sub": subject, "sid": "kc-sid-9"}
        if amr is not None:
            provider.claims["amr"] = amr

        response = await callback(harness.client, code=CODE, state=started.state)

        assert response.headers["location"] == "/"
        app_session = await _session_for(harness, response)
        assert app_session.provider_session_id == "kc-sid-9"
        if mfa:
            stamped = app_session.mfa_authenticated_at.replace(tzinfo=UTC)
            assert abs(datetime.now(UTC) - stamped) < timedelta(seconds=30)
        else:
            assert app_session.mfa_authenticated_at is None
        (event,) = await _events(harness, "auth.web_sign_in.succeeded")
        assert event.event_metadata["mfa"] is mfa

    run(database_url, monkeypatch, scenario)


def test_cancelled_sign_in_redirects_with_code_and_never_echoes_error_description(
    database_url, monkeypatch, caplog: pytest.LogCaptureFixture
) -> None:
    secret_text = "SECRET-PROVIDER-DESCRIPTION"

    async def scenario(harness, provider) -> None:
        started = await start_sign_in(harness.client, provider, return_to="/schedule")
        with caplog.at_level(logging.DEBUG):
            response = await callback(
                harness.client,
                error="access_denied",
                error_description=secret_text,
                state=started.state,
            )
        _, query = location_error(response)
        assert query == {"error": "auth.sign_in_cancelled", "returnTo": "/schedule"}
        assert secret_text not in response.headers["location"]
        assert secret_text not in caplog.text
        assert is_cleared(response, AUTH_COOKIE_NAME)
        _assert_no_store(response)
        assert set_cookie_header(response, SESSION_COOKIE_NAME) is None
        assert await _count(harness, ApplicationSession) == 0
        (event,) = await _events(harness, "auth.web_sign_in.failed")
        assert event.event_metadata["error"] == "auth.sign_in_cancelled"
        assert secret_text not in str(event.event_metadata)

    run(database_url, monkeypatch, scenario)


async def _expire(harness) -> None:
    async with harness.sessions() as session, session.begin():
        row = await session.scalar(select(AuthorizationRequest))
        row.expires_at = datetime.now(UTC) - timedelta(seconds=1)


@pytest.mark.parametrize(
    "case", ["unknown", "used", "expired", "no_binding_cookie", "other_binding_cookie"]
)
def test_state_and_binding_failures_are_sign_in_expired(database_url, monkeypatch, case) -> None:
    async def scenario(harness, provider) -> None:
        _, subject = await _user(harness)
        started = await start_sign_in(
            harness.client, provider, set_binding=case != "no_binding_cookie"
        )
        provider.claims = {"sub": subject, "sid": "s"}
        state = started.state
        if case == "unknown":
            state = "not-a-known-state"
        elif case == "used":
            assert (await callback(harness.client, code=CODE, state=state)).status_code == 302
            harness.client.cookies.set(AUTH_COOKIE_NAME, started.binding)
        elif case == "expired":
            await _expire(harness)
        elif case == "other_binding_cookie":
            harness.client.cookies.set(AUTH_COOKIE_NAME, "someone-elses-binding")
        before = len(provider.calls_to(TOKEN_ENDPOINT))

        response = await callback(harness.client, code=CODE, state=state)

        _, query = location_error(response)
        assert query["error"] == "auth.sign_in_expired"
        assert len(provider.calls_to(TOKEN_ENDPOINT)) == before  # no code exchange
        _assert_no_store(response)
        sessions = await _count(harness, ApplicationSession)
        assert sessions == (1 if case == "used" else 0)
        (failed,) = await _events(harness, "auth.web_sign_in.failed")
        assert failed.event_metadata["error"] == "auth.sign_in_expired"

    run(database_url, monkeypatch, scenario)


def test_callback_without_state_or_code_is_sign_in_expired_or_failed(
    database_url, monkeypatch
) -> None:
    async def scenario(harness, provider) -> None:
        response = await callback(harness.client)
        _, query = location_error(response)
        assert query["error"] in {"auth.sign_in_expired", "auth.sign_in_failed"}

    run(database_url, monkeypatch, scenario)


@pytest.mark.parametrize("fault", ["token_timeout", "jwks_timeout", "token_5xx"])
def test_provider_outage_is_sign_in_unavailable(database_url, monkeypatch, fault) -> None:
    async def scenario(harness, provider) -> None:
        _, subject = await _user(harness)
        started = await start_sign_in(harness.client, provider, return_to="/schedule")
        provider.claims = {"sub": subject, "sid": "s"}
        request = httpx.Request("POST", TOKEN_ENDPOINT)
        if fault == "token_timeout":
            provider.token_fault = httpx.ReadTimeout("timed out", request=request)
        elif fault == "jwks_timeout":
            provider.jwks_fault = httpx.ConnectTimeout("timed out", request=request)
        else:
            provider.token_status = 503

        response = await callback(harness.client, code=CODE, state=started.state)

        _, query = location_error(response)
        assert query == {"error": "auth.sign_in_unavailable", "returnTo": "/schedule"}
        assert await _count(harness, ApplicationSession) == 0
        for outbound in provider.calls_to(TOKEN_ENDPOINT) + provider.calls_to(JWKS_URI):
            assert outbound.extensions["timeout"]["read"] == 5
            assert outbound.extensions["timeout"]["connect"] == 5
        (failed,) = await _events(harness, "auth.web_sign_in.failed")
        assert failed.event_metadata["error"] == "auth.sign_in_unavailable"

    run(database_url, monkeypatch, scenario)


def test_discovery_failure_on_start_redirects_to_sign_in_unavailable(
    database_url, monkeypatch
) -> None:
    async def scenario(harness, provider) -> None:
        provider.discovery_fault = httpx.ConnectError("down", request=httpx.Request("GET", ISSUER))
        response = await harness.client.get("/api/v1/auth/sign-in", params={"returnTo": "/x"})
        _, query = location_error(response)
        assert query["error"] == "auth.sign_in_unavailable"
        _assert_no_store(response)
        assert await _count(harness, AuthorizationRequest) == 0

    run(database_url, monkeypatch, scenario)


def test_offboarded_account_is_account_disabled(database_url, monkeypatch) -> None:
    async def scenario(harness, provider) -> None:
        _, subject = await _user(harness, disabled=True)
        started = await start_sign_in(harness.client, provider)
        provider.claims = {"sub": subject, "sid": "s"}

        response = await callback(harness.client, code=CODE, state=started.state)

        _, query = location_error(response)
        assert query["error"] == "auth.account_disabled"
        assert set_cookie_header(response, SESSION_COOKIE_NAME) is None
        assert await _count(harness, ApplicationSession) == 0
        (failed,) = await _events(harness, "auth.web_sign_in.failed")
        assert failed.event_metadata["error"] == "auth.account_disabled"

    run(database_url, monkeypatch, scenario)


@pytest.mark.parametrize("fault", ["bad_signature", "nonce_mismatch", "token_rejected"])
def test_verification_failures_are_sign_in_failed(database_url, monkeypatch, fault) -> None:
    async def scenario(harness, provider) -> None:
        _, subject = await _user(harness)
        started = await start_sign_in(harness.client, provider)
        provider.claims = {"sub": subject, "sid": "s"}
        if fault == "bad_signature":
            provider.sign_with_other_key = True
        elif fault == "nonce_mismatch":
            provider.claims["nonce"] = "a-different-nonce"
        else:
            provider.token_status = 400

        response = await callback(harness.client, code=CODE, state=started.state)

        _, query = location_error(response)
        assert query["error"] == "auth.sign_in_failed"
        assert await _count(harness, ApplicationSession) == 0
        (failed,) = await _events(harness, "auth.web_sign_in.failed")
        assert failed.event_metadata["error"] == "auth.sign_in_failed"

    run(database_url, monkeypatch, scenario)


@pytest.mark.parametrize(
    "return_to",
    ["https://evil.example/", "//evil.example/", "/\\evil.example", "javascript:alert(1)"],
)
def test_open_redirect_return_target_lands_on_root(database_url, monkeypatch, return_to) -> None:
    async def scenario(harness, provider) -> None:
        _, subject = await _user(harness)
        started = await start_sign_in(harness.client, provider, return_to=return_to)
        provider.claims = {"sub": subject, "sid": "s"}
        async with harness.sessions() as session:
            assert (await session.scalar(select(AuthorizationRequest))).return_to == "/"

        response = await callback(harness.client, code=CODE, state=started.state)

        assert response.headers["location"] == "/"

    run(database_url, monkeypatch, scenario)


def test_audit_events_carry_no_email_tokens_or_codes(database_url, monkeypatch) -> None:
    async def scenario(harness, provider) -> None:
        user_id, subject = await _user(harness)
        started = await start_sign_in(harness.client, provider)
        provider.claims = {"sub": subject, "sid": "s"}
        await callback(harness.client, code=CODE, state=started.state)
        failed = await start_sign_in(harness.client, provider)
        await callback(harness.client, code=CODE, state="bad-" + failed.state)

        async with harness.sessions() as session:
            events = list(
                await session.scalars(
                    select(SecurityAuditEvent).where(
                        SecurityAuditEvent.event_type.like("auth.web_sign_in.%")
                    )
                )
            )
            email = (await session.get(User, user_id)).email
        assert {e.event_type for e in events} == {
            "auth.web_sign_in.succeeded",
            "auth.web_sign_in.failed",
        }
        for event in events:
            dump = str(event.event_metadata) + str(event.request_id)
            for forbidden in (
                email,
                CODE,
                provider.id_token(),
                started.state,
                "fake-client-secret",
            ):
                assert forbidden not in dump

    run(database_url, monkeypatch, scenario)


def test_sign_in_failure_logs_have_the_code_but_no_personal_data(
    database_url, monkeypatch, caplog: pytest.LogCaptureFixture
) -> None:
    async def scenario(harness, provider) -> None:
        user_id, subject = await _user(harness)
        started = await start_sign_in(harness.client, provider)
        provider.claims = {"sub": subject, "sid": "s", "email": "leak@example.org"}
        provider.sign_with_other_key = True
        with caplog.at_level(logging.DEBUG):
            await callback(
                harness.client, code=CODE, state=started.state, error_description="LEAK-DESC"
            )
        assert "auth.web_sign_in" in caplog.text
        for forbidden in ("LEAK-DESC", "leak@example.org", CODE, "fake-client-secret"):
            assert forbidden not in caplog.text
        # The problem code and latency are structured fields, not message text.
        (failed,) = [
            r for r in caplog.records if r.getMessage().startswith("auth.web_sign_in.failed")
        ]
        assert failed.code == "auth.sign_in_failed"
        assert isinstance(failed.latency_ms, float)
        assert failed.latency_ms >= 0

    run(database_url, monkeypatch, scenario)


def test_both_routes_refuse_caching_and_referrers_even_when_failing(
    database_url, monkeypatch
) -> None:
    async def scenario(harness, provider) -> None:
        started = await start_sign_in(harness.client, provider)
        _assert_no_store(started.response)
        _assert_no_store(await callback(harness.client, code=CODE, state="unknown"))

    run(database_url, monkeypatch, scenario)
