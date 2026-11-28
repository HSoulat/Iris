"""Email change access rules (feature 011, T027): authentication, recent sign-in/MFA, logs."""

import asyncio
import logging
from collections.abc import Iterator
from pathlib import Path

import pytest
from fixtures.identity_api import as_user, identity_api, migrated_url

REQUEST = "/api/v1/me/email-change"
CONFIRM = "/api/v1/email-change/confirmation"


@pytest.fixture
def database_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    monkeypatch.setenv("IRIS_WEB_BASE_URL", "https://iris.test")
    yield from migrated_url("sqlite", tmp_path, monkeypatch)


def test_request_and_cancel_require_authentication(database_url: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            posted = await harness.client.post(REQUEST, json={"newEmail": "a@iris.test"})
            deleted = await harness.client.delete(REQUEST)
            assert posted.status_code == deleted.status_code == 401
            assert harness.notifications.sent == []

    asyncio.run(scenario())


def test_confirmation_is_public_but_a_bad_body_is_refused(database_url: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            assert (await harness.client.post(CONFIRM, json={})).status_code == 422
            long_token = await harness.client.post(CONFIRM, json={"token": "x" * 513})
            assert long_token.status_code == 422
            unknown = await harness.client.post(CONFIRM, json={"token": "x" * 30})
            assert unknown.status_code == 410

    asyncio.run(scenario())


@pytest.mark.parametrize("role", ["professor", "owner"])
def test_staff_need_a_recent_mfa_as_well_as_a_recent_sign_in(database_url: str, role: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            user = await harness.add_user(f"{role}@iris.test", (role,))
            body = {"newEmail": f"new-{role}@iris.test"}
            ok = await harness.client.post(REQUEST, json=body, headers=as_user(user, role))
            assert ok.status_code == 202, ok.text
            for extra in ({"X-Test-No-MFA": "1"}, {"X-Test-Stale-Sign-In": "1"}):
                denied = await harness.client.post(
                    REQUEST, json=body, headers={**as_user(user, role), **extra}
                )
                assert denied.status_code == 401, (extra, denied.text)
                assert denied.json()["code"] == "auth.reauthentication_required"

    asyncio.run(scenario())


def test_users_without_a_role_are_denied(database_url: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            user = await harness.add_user("norole@iris.test", ())
            response = await harness.client.post(
                REQUEST, json={"newEmail": "x@iris.test"}, headers=as_user(user, "")
            )
            assert response.status_code == 401
            assert harness.notifications.sent == []

    asyncio.run(scenario())


def test_logs_never_hold_the_token_the_link_or_addresses(
    database_url: str, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.DEBUG)

    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            ana = await harness.add_user("ana-secret@iris.test")
            await harness.client.post(
                REQUEST,
                json={"newEmail": "ana-new-secret@iris.test"},
                headers=as_user(ana, "student"),
            )
            token = harness.notifications.sent[-1]["link"].rsplit("=", 1)[1]
            harness.notifications.raises = True  # Make the notice fail so it gets logged
            await harness.client.post(CONFIRM, json={"token": token})
            harness.keycloak.result = "service_unavailable"
            await harness.client.post(CONFIRM, json={"token": "y" * 40})
            assert token
            text = "\n".join(
                record.getMessage() + repr(getattr(record, "__dict__", {}))
                for record in caplog.records
            )
            assert token not in text
            assert "secret@iris.test" not in text
            assert "account/email/confirm" not in text

    asyncio.run(scenario())
