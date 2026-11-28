"""Feature 014 (T010): ``mode=reauthenticate`` re-verifies the second factor of a session.

Uses the fake provider of ``tests/fixtures/fake_oidc.py`` (see test_web_sign_in.py for the
names the implementation must follow). Expected behaviour:

- ``GET /auth/sign-in?mode=reauthenticate`` with a valid session cookie stores the session id
  in the authorization request and sends ``prompt=login&max_age=0``; without a session cookie
  (or with an unknown one) it behaves as ``sign-in`` (mode stored as ``sign-in``, no prompt).
- The callback refreshes that session's ``mfa_authenticated_at`` (when ``amr`` has a second
  factor) and creates no session and no new session cookie. A subject that differs from the
  session's user gives ``auth.sign_in_failed`` and leaves the session untouched.
- Audit events ``auth.web_reauthentication.succeeded`` / ``.failed`` (metadata ``error`` holds
  the code on failure), never the ``auth.web_sign_in.*`` ones.
"""

import asyncio
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from fixtures.fake_oidc import (
    AUTH_COOKIE_NAME,
    FakeProvider,
    callback,
    is_cleared,
    location_error,
    set_cookie_header,
    start_sign_in,
    web_sign_in_env,
)
from fixtures.identity_api import add_web_session, identity_api, migrated_url
from sqlalchemy import func, select

from identity.auth.web_sessions import SESSION_COOKIE_NAME
from identity.models.accounts import ApplicationSession, AuthorizationRequest, SecurityAuditEvent

CODE = "fake-authorization-code"
STALE = timedelta(hours=1)


@pytest.fixture
def database_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url("sqlite", tmp_path, monkeypatch)


def run(database_url, monkeypatch, scenario) -> None:
    provider = FakeProvider()

    async def main() -> None:
        async with identity_api(database_url) as harness:
            with web_sign_in_env(provider, monkeypatch):
                await scenario(harness, provider)

    asyncio.run(main())


async def _staff_session(harness):
    """A teacher with a web session whose second factor was verified an hour ago."""
    user_id = await harness.add_user("teacher@example.org", ("professor",))
    web = await add_web_session(harness.sessions, user_id, now=datetime.now(UTC) - STALE)
    async with harness.sessions() as session, session.begin():
        row = await session.get(ApplicationSession, web.id)
        row.expires_at = datetime.now(UTC) + timedelta(hours=8)
        row.mfa_authenticated_at = datetime.now(UTC) - STALE
    harness.client.cookies.set(SESSION_COOKIE_NAME, web.cookie)
    return user_id, f"sub-{user_id}", web


async def _load(harness, session_id) -> ApplicationSession:
    async with harness.sessions() as session:
        return await session.get(ApplicationSession, session_id)


async def _event_types(harness) -> list[str]:
    async with harness.sessions() as session:
        return list(await session.scalars(select(SecurityAuditEvent.event_type)))


def test_reauthenticate_asks_the_provider_for_a_fresh_login(database_url, monkeypatch) -> None:
    async def scenario(harness, provider) -> None:
        _, _, web = await _staff_session(harness)

        started = await start_sign_in(
            harness.client, provider, mode="reauthenticate", return_to="/admin/payments"
        )

        assert started.params["prompt"] == "login"
        assert started.params["max_age"] == "0"
        async with harness.sessions() as session:
            row = await session.scalar(select(AuthorizationRequest))
        assert (row.mode, row.session_id, row.return_to) == (
            "reauthenticate",
            web.id,
            "/admin/payments",
        )

    run(database_url, monkeypatch, scenario)


def test_callback_refreshes_the_existing_session_without_creating_one(
    database_url, monkeypatch
) -> None:
    async def scenario(harness, provider) -> None:
        user_id, subject, web = await _staff_session(harness)
        started = await start_sign_in(
            harness.client, provider, mode="reauthenticate", return_to="/admin/payments"
        )
        provider.claims = {"sub": subject, "sid": "kc-sid-2", "amr": ["pwd", "otp"]}

        response = await callback(harness.client, code=CODE, state=started.state)

        assert response.status_code == 302
        assert response.headers["location"] == "/admin/payments"
        assert response.headers["cache-control"] == "no-store"
        assert is_cleared(response, AUTH_COOKIE_NAME)
        assert set_cookie_header(response, SESSION_COOKIE_NAME) is None
        refreshed = await _load(harness, web.id)
        assert abs(datetime.now(UTC) - refreshed.mfa_authenticated_at.replace(tzinfo=UTC)) < (
            timedelta(seconds=30)
        )
        assert refreshed.revoked_at is None
        async with harness.sessions() as session:
            assert await session.scalar(select(func.count()).select_from(ApplicationSession)) == 1
            assert await session.scalar(select(func.count()).select_from(AuthorizationRequest)) == 0
        types = await _event_types(harness)
        assert "auth.web_reauthentication.succeeded" in types
        assert not [t for t in types if t.startswith("auth.web_sign_in")]

    run(database_url, monkeypatch, scenario)


def test_subject_mismatch_fails_and_leaves_the_session_unchanged(database_url, monkeypatch) -> None:
    async def scenario(harness, provider) -> None:
        _, _, web = await _staff_session(harness)
        other = await harness.add_user("other@example.org", ("student",))
        before = await _load(harness, web.id)
        started = await start_sign_in(
            harness.client, provider, mode="reauthenticate", return_to="/admin/payments"
        )
        provider.claims = {"sub": f"sub-{other}", "sid": "kc-sid-3", "amr": ["pwd", "otp"]}

        response = await callback(harness.client, code=CODE, state=started.state)

        _, query = location_error(response)
        assert query["error"] == "auth.sign_in_failed"
        assert set_cookie_header(response, SESSION_COOKIE_NAME) is None
        after = await _load(harness, web.id)
        assert after.mfa_authenticated_at == before.mfa_authenticated_at
        assert after.provider_session_id == before.provider_session_id
        assert after.revoked_at is None
        async with harness.sessions() as session:
            assert await session.scalar(select(func.count()).select_from(ApplicationSession)) == 1
            failed = await session.scalar(
                select(SecurityAuditEvent).where(
                    SecurityAuditEvent.event_type == "auth.web_reauthentication.failed"
                )
            )
        assert failed.event_metadata["error"] == "auth.sign_in_failed"

    run(database_url, monkeypatch, scenario)


def test_without_a_session_cookie_the_mode_behaves_as_sign_in(database_url, monkeypatch) -> None:
    async def scenario(harness, provider) -> None:
        user_id = await harness.add_user("student@example.org", ("student",))
        started = await start_sign_in(harness.client, provider, mode="reauthenticate")

        assert "prompt" not in started.params and "max_age" not in started.params
        async with harness.sessions() as session:
            row = await session.scalar(select(AuthorizationRequest))
        assert (row.mode, row.session_id) == ("sign-in", None)

        provider.claims = {"sub": f"sub-{user_id}", "sid": "kc-sid-4"}
        response = await callback(harness.client, code=CODE, state=started.state)

        assert response.headers["location"] == "/"
        assert set_cookie_header(response, SESSION_COOKIE_NAME) is not None
        types = await _event_types(harness)
        assert "auth.web_sign_in.succeeded" in types
        assert "auth.web_reauthentication.succeeded" not in types

    run(database_url, monkeypatch, scenario)
