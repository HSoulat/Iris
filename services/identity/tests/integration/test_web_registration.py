"""Web registration (feature 014, US2): ``mode=register`` and first-callback provisioning."""

import asyncio
from collections.abc import Iterator
from pathlib import Path

import pytest
from fixtures.fake_oidc import (
    FakeProvider,
    callback,
    location_error,
    start_sign_in,
    web_sign_in_env,
)
from fixtures.identity_api import STUDIO_ID, identity_api, migrated_url
from sqlalchemy import func, select

from identity.auth.web_sessions import SESSION_COOKIE_NAME, credential_digest
from identity.models.accounts import ApplicationSession, RoleAssignment, User

CODE = "fake-authorization-code"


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


def test_register_mode_sends_prompt_create(database_url, monkeypatch) -> None:
    async def scenario(harness, provider) -> None:
        started = await start_sign_in(harness.client, provider, mode="register")
        assert started.params["prompt"] == "create"
        plain = await start_sign_in(harness.client, provider)
        assert "prompt" not in plain.params

    run(database_url, monkeypatch, scenario)


@pytest.mark.parametrize("mode", ["register", "sign-in"])
def test_new_subject_is_provisioned_as_student_with_a_web_session(
    database_url, monkeypatch, mode
) -> None:
    async def scenario(harness, provider) -> None:
        started = await start_sign_in(harness.client, provider, mode=mode, return_to="/bookings")
        provider.claims = {
            "sub": "kc-new-subject",
            "sid": "kc-sid",
            "email": "New.Student@Example.org",
            "given_name": "Ada",
            "family_name": "Lovelace",
        }

        response = await callback(harness.client, code=CODE, state=started.state)

        assert response.status_code == 302
        assert response.headers["location"] == "/bookings"
        cookie = response.cookies.get(SESSION_COOKIE_NAME) or next(
            h.partition("=")[2].split(";", 1)[0]
            for h in response.headers.get_list("set-cookie")
            if h.startswith(SESSION_COOKIE_NAME)
        )
        async with harness.sessions() as session:
            user = await session.scalar(
                select(User).where(User.identity_subject == "kc-new-subject")
            )
            assert user is not None and user.status == "active"
            assert (user.email, user.given_name, user.family_name) == (
                "new.student@example.org",
                "Ada",
                "Lovelace",
            )
            roles = list(
                await session.scalars(
                    select(RoleAssignment.role).where(
                        RoleAssignment.user_id == user.id,
                        RoleAssignment.studio_id == STUDIO_ID,
                        RoleAssignment.status == "active",
                    )
                )
            )
            assert roles == ["student"]
            app_session = await session.scalar(
                select(ApplicationSession).where(
                    ApplicationSession.credential_digest == credential_digest(cookie)
                )
            )
            assert (app_session.user_id, app_session.session_type) == (user.id, "web")

    run(database_url, monkeypatch, scenario)


def test_disabled_existing_account_is_still_refused(database_url, monkeypatch) -> None:
    async def scenario(harness, provider) -> None:
        user_id = await harness.add_user("gone@example.org", ("student",))
        async with harness.sessions() as session, session.begin():
            (await session.get(User, user_id)).status = "disabled"
        started = await start_sign_in(harness.client, provider, mode="register")
        provider.claims = {"sub": f"sub-{user_id}", "email": "gone@example.org"}

        response = await callback(harness.client, code=CODE, state=started.state)

        _, query = location_error(response)
        assert query["error"] == "auth.account_disabled"
        async with harness.sessions() as session:
            assert await session.scalar(select(func.count()).select_from(ApplicationSession)) == 0

    run(database_url, monkeypatch, scenario)


def test_existing_email_with_another_subject_reveals_nothing_about_the_email(
    database_url, monkeypatch
) -> None:
    async def scenario(harness, provider) -> None:
        await harness.add_user("taken@example.org", ("student",))
        started = await start_sign_in(harness.client, provider, mode="register")
        provider.claims = {"sub": "kc-other-subject", "email": "taken@example.org"}

        response = await callback(harness.client, code=CODE, state=started.state)

        _, query = location_error(response)
        assert query["error"] == "auth.sign_in_failed"
        assert "email" not in response.headers["location"].lower()
        assert "taken" not in response.headers["location"]
        async with harness.sessions() as session:
            assert await session.scalar(select(func.count()).select_from(ApplicationSession)) == 0
            assert (
                await session.scalar(
                    select(User).where(User.identity_subject == "kc-other-subject")
                )
                is None
            )

    run(database_url, monkeypatch, scenario)
