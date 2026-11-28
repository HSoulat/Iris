"""Email change (feature 011, US2): request, replace, cancel, confirm, expiry, audit, export."""

import asyncio
import hashlib
import re
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import UUID

import pytest
from fixtures.identity_api import as_user, identity_api, migrated_url
from fixtures.personal_data import FakeServices, api_with_services
from sqlalchemy import select

from identity.api import profile as profile_api
from identity.auth.rate_limit import SlidingWindowLimiter
from identity.main import app
from identity.models.accounts import EmailChange, SecurityAuditEvent, User

REQUEST = "/api/v1/me/email-change"
CONFIRM = "/api/v1/email-change/confirmation"
NEW = "ana.new@iris.test"


@pytest.fixture(params=["sqlite", "postgresql"])
def database_url(request, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url(request.param, tmp_path, monkeypatch)


@pytest.fixture(autouse=True)
def web_origin_and_limiter(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("IRIS_WEB_BASE_URL", "https://iris.test")
    monkeypatch.setattr(profile_api, "confirm_limiter", SlidingWindowLimiter(limit=100))


def _token_of(harness) -> str:
    link = harness.notifications.sent[-1]["link"]
    match = re.fullmatch(r"https://iris\.test/account/email/confirm#token=([\w-]+)", link)
    assert match, link
    return match.group(1)


async def _rows(harness) -> list[EmailChange]:
    async with harness.sessions() as session:
        return list(await session.scalars(select(EmailChange)))


async def _audit(harness, event_type: str) -> list[SecurityAuditEvent]:
    async with harness.sessions() as session:
        return list(
            await session.scalars(
                select(SecurityAuditEvent).where(SecurityAuditEvent.event_type == event_type)
            )
        )


async def _ask(harness, user, email=NEW, **extra):
    return await harness.client.post(
        REQUEST, json={"newEmail": email}, headers={**as_user(user, "student"), **extra}
    )


def test_request_stores_only_the_token_hash_and_emails_the_link(database_url: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            ana = await harness.add_user("ana@iris.test")
            before = datetime.now(UTC)
            response = await _ask(harness, ana, "  Ana.New@Iris.test ")
            assert response.status_code == 202, response.text
            (row,) = await _rows(harness)
            token = _token_of(harness)
            assert row.token_hash == hashlib.sha256(token.encode()).hexdigest()
            assert token not in repr(row.__dict__.values())
            assert row.new_email == NEW
            assert len(token) >= 43  # 32 random bytes, URL-safe
            expires = row.expires_at.replace(tzinfo=UTC)
            requested = row.requested_at.replace(tzinfo=UTC)
            assert expires - requested == timedelta(hours=24)
            assert before - timedelta(seconds=5) <= requested <= datetime.now(UTC)
            (mail,) = harness.notifications.sent
            assert (mail["kind"], mail["to"], mail["language"]) == (
                "email_change_confirmation",
                NEW,
                "fr",
            )
            assert harness.keycloak.calls == []  # Nothing changes before confirmation

    asyncio.run(scenario())


def test_second_request_replaces_the_first_and_the_old_token_is_gone(database_url: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            ana = await harness.add_user("ana@iris.test")
            await _ask(harness, ana, "first@iris.test")
            first = _token_of(harness)
            assert (await _ask(harness, ana, "second@iris.test")).status_code == 202
            (row,) = await _rows(harness)
            assert row.new_email == "second@iris.test"
            old = await harness.client.post(CONFIRM, json={"token": first})
            assert old.status_code == 410
            assert old.json()["code"] == "profile.email_change_expired"

    asyncio.run(scenario())


def test_expired_pending_row_does_not_block_a_new_request(database_url: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            ana = await harness.add_user("ana@iris.test")
            bob = await harness.add_user("bob@iris.test")
            old = datetime.now(UTC) - timedelta(days=2)
            async with harness.sessions() as session, session.begin():
                session.add(
                    EmailChange(
                        user_id=bob,
                        new_email=NEW,
                        token_hash="a" * 64,
                        requested_at=old,
                        expires_at=old + timedelta(hours=24),
                    )
                )
            assert (await _ask(harness, ana)).status_code == 202
            assert [row.user_id for row in await _rows(harness)] == [ana]

    asyncio.run(scenario())


def test_stale_sign_in_gets_401_reauthentication_required(database_url: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            ana = await harness.add_user("ana@iris.test")
            response = await _ask(harness, ana, **{"X-Test-Stale-Sign-In": "1"})
            assert response.status_code == 401
            assert response.json()["code"] == "auth.reauthentication_required"
            assert await _rows(harness) == [] and harness.notifications.sent == []

    asyncio.run(scenario())


def test_unavailable_address_has_the_same_answer_for_a_user_and_a_pending_change(
    database_url: str,
) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            ana = await harness.add_user("ana@iris.test")
            bob = await harness.add_user("bob@iris.test")
            cleo = await harness.add_user("cleo@iris.test")
            held = await _ask(harness, ana, "Bob@Iris.test")
            await _ask(harness, bob, "pending@iris.test")
            pending = await _ask(harness, cleo, "pending@iris.test")
            assert held.status_code == pending.status_code == 409
            assert held.json()["code"] == pending.json()["code"] == "profile.email_unavailable"
            assert held.json()["field"] == pending.json()["field"] == "newEmail"
            assert {**held.json(), "requestId": None} == {**pending.json(), "requestId": None}
            assert [row.user_id for row in await _rows(harness)] == [bob]

    asyncio.run(scenario())


@pytest.mark.parametrize(
    ("email", "code"),
    [
        ("not-an-email", "profile.email_invalid"),
        ("a b@iris.test", "profile.email_invalid"),
        ("ana@localhost", "profile.email_invalid"),
        ("ANA@iris.test ", "profile.email_unchanged"),
    ],
)
def test_invalid_and_unchanged_addresses_are_422(database_url: str, email: str, code: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            ana = await harness.add_user("ana@iris.test")
            response = await _ask(harness, ana, email)
            assert response.status_code == 422, response.text
            assert response.json()["code"] == code
            assert response.json()["field"] == "newEmail"

    asyncio.run(scenario())


@pytest.mark.parametrize("failure", ["adapter_none", "status_502", "not_configured", "raises"])
def test_request_is_503_when_the_adapter_or_notifications_fail(
    database_url: str, failure: str
) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            ana = await harness.add_user("ana@iris.test")
            assert (await _ask(harness, ana, "keep@iris.test")).status_code == 202
            if failure == "adapter_none":
                app.state.keycloak_admin = None
            elif failure == "status_502":
                harness.notifications.status = 502
            elif failure == "not_configured":
                harness.notifications.status = 200
            else:
                harness.notifications.raises = True
            response = await _ask(harness, ana)
            assert response.status_code == 503
            assert response.json()["code"] == "profile.email_change_unavailable"
            (row,) = await _rows(harness)  # The earlier pending change is untouched
            assert row.new_email == "keep@iris.test"

    asyncio.run(scenario())


def test_cancel_is_204_and_idempotent(database_url: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            ana = await harness.add_user("ana@iris.test")
            await _ask(harness, ana)
            token = _token_of(harness)
            for _ in range(2):
                response = await harness.client.delete(REQUEST, headers=as_user(ana, "student"))
                assert response.status_code == 204
            assert await _rows(harness) == []
            assert (await harness.client.post(CONFIRM, json={"token": token})).status_code == 410
            assert len(await _audit(harness, "email_change.cancelled")) == 1

    asyncio.run(scenario())


def test_confirm_changes_both_sides_deletes_the_row_and_notifies_the_old_address(
    database_url: str,
) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            ana = await harness.add_user("ana@iris.test")
            await _ask(harness, ana)
            token = _token_of(harness)
            # Public: no credentials at all.
            response = await harness.client.post(CONFIRM, json={"token": token})
            assert response.status_code == 204, response.text
            async with harness.sessions() as session:
                user = await session.get(User, ana)
                assert user.email == NEW
                assert harness.keycloak.calls == [(user.identity_subject, NEW)]
            assert await _rows(harness) == []
            assert harness.notifications.sent[-1] == {
                "kind": "email_changed_notice",
                "to": "ana@iris.test",
                "language": "fr",
            }
            again = await harness.client.post(CONFIRM, json={"token": token})
            assert again.status_code == 410
            assert again.json()["code"] == "profile.email_change_expired"

    asyncio.run(scenario())


def test_a_failing_notice_does_not_undo_the_change(database_url: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            ana = await harness.add_user("ana@iris.test")
            await _ask(harness, ana)
            token = _token_of(harness)
            harness.notifications.raises = True
            assert (await harness.client.post(CONFIRM, json={"token": token})).status_code == 204
            async with harness.sessions() as session:
                assert (await session.get(User, ana)).email == NEW

    asyncio.run(scenario())


def test_unknown_and_expired_tokens_are_both_410(database_url: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            ana = await harness.add_user("ana@iris.test")
            await _ask(harness, ana)
            token = _token_of(harness)
            async with harness.sessions() as session, session.begin():
                row = await session.get(EmailChange, ana)
                row.expires_at = datetime.now(UTC) - timedelta(seconds=1)
            for value in (token, "unknown-token-value"):
                response = await harness.client.post(CONFIRM, json={"token": value})
                assert response.status_code == 410
                assert response.json()["code"] == "profile.email_change_expired"
            assert harness.keycloak.calls == []
            async with harness.sessions() as session:
                assert (await session.get(User, ana)).email == "ana@iris.test"

    asyncio.run(scenario())


def test_an_address_taken_in_the_meantime_is_409(database_url: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            ana = await harness.add_user("ana@iris.test")
            await _ask(harness, ana)
            token = _token_of(harness)
            await harness.add_user(NEW)
            response = await harness.client.post(CONFIRM, json={"token": token})
            assert response.status_code == 409
            assert response.json()["code"] == "profile.email_unavailable"
            assert harness.keycloak.calls == []

    asyncio.run(scenario())


def test_keycloak_failure_is_503_and_the_token_stays_valid(database_url: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            ana = await harness.add_user("ana@iris.test")
            await _ask(harness, ana)
            token = _token_of(harness)
            harness.keycloak.result = "service_unavailable"
            response = await harness.client.post(CONFIRM, json={"token": token})
            assert response.status_code == 503
            assert response.json()["code"] == "profile.email_change_unavailable"
            async with harness.sessions() as session:
                assert (await session.get(User, ana)).email == "ana@iris.test"
            assert len(await _rows(harness)) == 1
            assert await _audit(harness, "email_change.confirmed") == []
            harness.keycloak.result = "updated"
            assert (await harness.client.post(CONFIRM, json={"token": token})).status_code == 204

    asyncio.run(scenario())


def test_keycloak_address_unavailable_is_409(database_url: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            ana = await harness.add_user("ana@iris.test")
            await _ask(harness, ana)
            harness.keycloak.result = "address_unavailable"
            response = await harness.client.post(CONFIRM, json={"token": _token_of(harness)})
            assert response.status_code == 409
            assert response.json()["code"] == "profile.email_unavailable"

    asyncio.run(scenario())


def test_confirm_is_rate_limited_per_ip(database_url: str, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(profile_api, "confirm_limiter", SlidingWindowLimiter(limit=3))

    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            for _ in range(3):
                assert (
                    await harness.client.post(CONFIRM, json={"token": "x" * 20})
                ).status_code == 410
            limited = await harness.client.post(CONFIRM, json={"token": "x" * 20})
            assert limited.status_code == 429
            assert limited.json()["code"] == "profile.email_change_rate_limited"
            assert int(limited.headers["Retry-After"]) >= 1

    asyncio.run(scenario())


def test_audit_entries_carry_no_addresses(database_url: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            ana = await harness.add_user("ana@iris.test")
            await _ask(harness, ana)
            token = _token_of(harness)
            await harness.client.post(CONFIRM, json={"token": token})
            await _ask(harness, ana, "third@iris.test")
            await harness.client.delete(REQUEST, headers=as_user(ana, "student"))
            for event, count in (("requested", 2), ("confirmed", 1), ("cancelled", 1)):
                entries = await _audit(harness, f"email_change.{event}")
                assert len(entries) == count
                for entry in entries:
                    assert entry.subject_user_id == ana
                    text = repr(entry.event_metadata) + str(entry.request_id)
                    assert "iris.test" not in text and token not in text

    asyncio.run(scenario())


def test_profile_shows_the_pending_change_and_when_changing_is_allowed(database_url: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            ana = await harness.add_user("ana@iris.test")
            url = "/api/v1/me/profile"
            body = (await harness.client.get(url, headers=as_user(ana, "student"))).json()
            assert body["pendingEmailChange"] is None and body["emailChangeAllowed"] is True
            await _ask(harness, ana)
            body = (await harness.client.get(url, headers=as_user(ana, "student"))).json()
            assert body["pendingEmailChange"]["newEmail"] == NEW
            assert "expiresAt" in body["pendingEmailChange"]
            app.state.keycloak_admin = None
            body = (await harness.client.get(url, headers=as_user(ana, "student"))).json()
            assert body["emailChangeAllowed"] is False

    asyncio.run(scenario())


class _Claims:
    def __init__(self) -> None:
        self.claims: dict[str, object] = {}

    def verify_access_token(self, token: str) -> dict[str, object]:
        return dict(self.claims)


def test_a_token_issued_before_the_change_does_not_revert_the_email(database_url: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url, real_auth=True) as harness:
            verifier = _Claims()
            app.state.oidc_verifier = verifier
            bearer = {"Authorization": "Bearer token"}
            issued = datetime.now(UTC).timestamp() - 60
            verifier.claims = {"sub": "kc-1", "email": "ana@iris.test", "iat": issued}
            user_id = UUID((await harness.client.get("/api/v1/me", headers=bearer)).json()["id"])
            token = "t" * 43
            now = datetime.now(UTC)
            async with harness.sessions() as session, session.begin():
                session.add(
                    EmailChange(
                        user_id=user_id,
                        new_email=NEW,
                        token_hash=hashlib.sha256(token.encode()).hexdigest(),
                        requested_at=now,
                        expires_at=now + timedelta(hours=24),
                    )
                )
            assert (await harness.client.post(CONFIRM, json={"token": token})).status_code == 204

            # The access token was issued before the change and still carries the old address,
            # which another person may hold by now.
            other = await harness.add_user("ana@iris.test")
            stale = await harness.client.get("/api/v1/me", headers=bearer)
            assert stale.status_code == 200, stale.text
            async with harness.sessions() as session:
                assert (await session.get(User, user_id)).email == NEW
            assert other

            # A token issued after the change carries the new address and syncs normally.
            verifier.claims = {"sub": "kc-1", "email": NEW, "iat": datetime.now(UTC).timestamp()}
            assert (await harness.client.get("/api/v1/me", headers=bearer)).status_code == 200
            async with harness.sessions() as session:
                assert (await session.get(User, user_id)).email == NEW

    asyncio.run(scenario())


def test_export_holds_the_pending_change_and_erasure_drops_it(database_url: str) -> None:
    async def scenario() -> None:
        services = FakeServices()
        async with api_with_services(database_url, services) as harness:
            ana = await harness.add_user("ana@iris.test")
            export = "/api/v1/me/data-export?format=json"
            plain = await harness.client.get(export, headers=as_user(ana, "student"))
            assert plain.json()["profile"]["pendingEmailChange"] is None
            now = datetime.now(UTC)
            async with harness.sessions() as session, session.begin():
                session.add(
                    EmailChange(
                        user_id=ana,
                        new_email=NEW,
                        token_hash="b" * 64,
                        requested_at=now,
                        expires_at=now + timedelta(hours=24),
                    )
                )
            body = (await harness.client.get(export, headers=as_user(ana, "student"))).json()
            assert body["profile"]["pendingEmailChange"]["newEmail"] == NEW
            assert "expiresAt" in body["profile"]["pendingEmailChange"]
            pdf = await harness.client.get(
                "/api/v1/me/data-export?format=pdf", headers=as_user(ana, "student")
            )
            assert pdf.status_code == 200

            from identity.domain import account_deletion
            from identity.models import AccountDeletionRequest
            from identity.models.deletion import initial_steps

            async with harness.sessions() as session, session.begin():
                session.add(
                    AccountDeletionRequest(
                        user_id=ana,
                        status="in_progress",
                        steps=initial_steps(),
                        requested_at=datetime.now(UTC),
                    )
                )
            async with harness.sessions() as session:
                await account_deletion.process_open_requests(
                    session,
                    {name: services[name] for name in services.clients},
                    now=datetime.now(UTC),
                )
            assert await _rows(harness) == []

    asyncio.run(scenario())
