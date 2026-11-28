"""Account deletion (FR-060 to FR-062, research §16): request, ordered job, stall, deferral."""

import asyncio
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from fixtures.identity_api import (
    Harness,
    add_web_session,
    as_user,
    migrated_url,
)
from fixtures.personal_data import FakeServices, api_with_services
from iris_security.principal import SESSION_COOKIE_NAME
from sqlalchemy import select

from identity.domain import account_deletion
from identity.models import (
    AccountDeletionRequest,
    AgreementAcceptance,
    ApplicationSession,
    RoleAssignment,
    SecurityAuditEvent,
    User,
)

START = datetime(2026, 10, 20, 9, 0, tzinfo=UTC)


@pytest.fixture(params=["sqlite", "postgresql"])
def database_url(request, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url(request.param, tmp_path, monkeypatch)


@pytest.fixture
def services() -> FakeServices:
    return FakeServices()


async def _signed_in_student(harness: Harness, language: str = "fr") -> tuple[UUID, dict]:
    """A student who accepted agreement version 1, with a live browser session."""
    user_id = await harness.add_user(f"{uuid4().hex[:8]}@iris.test")
    async with harness.sessions() as session, session.begin():
        session.add(
            AgreementAcceptance(
                user_id=user_id, agreement_version=1, accepted_at=START, method="person"
            )
        )
        user = await session.get(User, user_id)
        user.preferred_language = language
    web = await add_web_session(harness.sessions, user_id)
    return user_id, {
        "Cookie": f"{SESSION_COOKIE_NAME}={web.cookie}",
        "X-CSRF-Token": web.csrf,
    }


async def _requests(harness: Harness) -> list[AccountDeletionRequest]:
    async with harness.sessions() as session:
        return list(await session.scalars(select(AccountDeletionRequest)))


async def _run_job(harness: Harness, services: FakeServices, now: datetime) -> None:
    async with harness.sessions() as session:
        await account_deletion.process_open_requests(
            session, {name: services[name] for name in services.clients}, now=now
        )


async def _start(harness: Harness, headers: dict, phrase: str = "SUPPRIMER"):
    return await harness.client.post(
        "/api/v1/me/deletion", json={"confirmationPhrase": phrase}, headers=headers
    )


def test_wrong_confirmation_phrase_is_a_validation_error(
    database_url: str, services: FakeServices
) -> None:
    async def scenario() -> None:
        async with api_with_services(database_url, services, real_auth=True) as harness:
            _, french = await _signed_in_student(harness, "fr")
            _, english = await _signed_in_student(harness, "en")
            for headers, phrase in ((french, "DELETE"), (english, "SUPPRIMER"), (french, "")):
                response = await _start(harness, headers, phrase)
                assert response.status_code == 422, response.text
                assert response.json()["code"] == "privacy.deletion_phrase_invalid"
                assert response.json()["field"] == "confirmationPhrase"
            assert await _requests(harness) == []

    asyncio.run(scenario())


@pytest.mark.parametrize("role", ["owner", "professor"])
def test_owner_and_professor_cannot_delete_their_account(
    database_url: str, services: FakeServices, role: str
) -> None:
    async def scenario() -> None:
        async with api_with_services(database_url, services, real_auth=True) as harness:
            user_id = await harness.add_user(f"{role}@iris.test", roles=("student", role))
            web = await add_web_session(harness.sessions, user_id)
            headers = {"Cookie": f"{SESSION_COOKIE_NAME}={web.cookie}", "X-CSRF-Token": web.csrf}
            response = await _start(harness, headers)
            assert response.status_code == 409
            assert response.json()["code"] == "privacy.deletion_role_conflict"
            assert await _requests(harness) == []
            async with harness.sessions() as session:
                assert (await session.get(User, user_id)).status == "active"

    asyncio.run(scenario())


def test_request_returns_202_signs_the_caller_out_and_stores_a_request(
    database_url: str, services: FakeServices
) -> None:
    async def scenario() -> None:
        async with api_with_services(database_url, services, real_auth=True) as harness:
            user_id, headers = await _signed_in_student(harness, "en")
            response = await _start(harness, headers, "DELETE")
            assert response.status_code == 202, response.text
            (request,) = await _requests(harness)
            assert request.user_id == user_id
            assert request.status == "in_progress" and request.stalled_at is None
            assert [request.steps[step]["status"] for step in ("commerce", "studio")] == [
                "pending",
                "pending",
            ]
            # Signed out at once, and the account cannot sign in again.
            assert (
                await harness.client.get("/api/v1/me", headers={"Cookie": headers["Cookie"]})
            ).status_code == 401
            async with harness.sessions() as session:
                assert (await session.get(User, user_id)).status == "disabled"
                assert all(
                    s.revoked_at is not None
                    for s in await session.scalars(select(ApplicationSession))
                )
            # Nothing is erased by the request itself; the job does that.
            assert services.log == []

    asyncio.run(scenario())


def test_job_erases_in_order_then_removes_the_account_and_audits(
    database_url: str, services: FakeServices
) -> None:
    async def scenario() -> None:
        async with api_with_services(database_url, services, real_auth=True) as harness:
            user_id, headers = await _signed_in_student(harness)
            await _start(harness, headers)
            await _run_job(harness, services, START)

            assert [(name, kind) for name, kind, _ in services.log] == [
                ("commerce", "erase"),
                ("studio", "erase"),
                ("notifications", "erase"),
            ]
            assert all(str(user_id) in path for _, _, path in services.log)
            (request,) = await _requests(harness)
            assert request.status == "completed" and request.completed_at is not None
            assert all(step["status"] == "done" for step in request.steps.values())
            async with harness.sessions() as session:
                assert await session.get(User, user_id) is None
                for model in (RoleAssignment, ApplicationSession, AgreementAcceptance):
                    rows = await session.scalars(select(model).where(model.user_id == user_id))
                    assert list(rows) == []
                events = list(
                    await session.scalars(
                        select(SecurityAuditEvent).where(
                            SecurityAuditEvent.event_type == "privacy.account_deleted"
                        )
                    )
                )
            assert len(events) == 1
            assert events[0].event_metadata["deletion_request_id"] == str(request.id)
            assert str(user_id) not in str(events[0].event_metadata)

            # Running the job again does nothing.
            await _run_job(harness, services, START + timedelta(hours=1))
            assert len(services.log) == 3

    asyncio.run(scenario())


def test_a_failing_step_backs_off_then_stalls_after_eight_attempts(
    database_url: str, services: FakeServices
) -> None:
    async def scenario() -> None:
        async with api_with_services(database_url, services, real_auth=True) as harness:
            user_id, headers = await _signed_in_student(harness)
            await _start(harness, headers)
            services["studio"].erase_default = 500

            await _run_job(harness, services, START)
            (request,) = await _requests(harness)
            assert request.steps["commerce"]["status"] == "done"
            assert request.steps["studio"]["attempts"] == 1
            # Backoff: an immediate re-run does not call studio again.
            calls = len(services.log)
            await _run_job(harness, services, START + timedelta(seconds=1))
            assert len(services.log) == calls

            for attempt in range(2, 9):
                await _run_job(harness, services, START + timedelta(hours=attempt))
            (request,) = await _requests(harness)
            assert request.steps["studio"]["attempts"] == 8
            assert request.steps["studio"]["status"] == "failed"
            assert request.steps["studio"]["last_error_code"]
            assert request.status == "in_progress" and request.stalled_at is not None
            assert request.steps["notifications"]["status"] == "pending"
            studio_calls = [entry for entry in services.log if entry[0] == "studio"]
            assert len(studio_calls) == 8

            # A stalled request is left alone, and the profile is still there.
            await _run_job(harness, services, START + timedelta(days=2))
            assert len([e for e in services.log if e[0] == "studio"]) == 8
            async with harness.sessions() as session:
                assert await session.get(User, user_id) is not None

    asyncio.run(scenario())


def test_stalled_request_shows_as_an_attention_item_for_the_owner(
    database_url: str, services: FakeServices
) -> None:
    async def scenario() -> None:
        async with api_with_services(database_url, services) as harness:
            owner = await harness.add_user("boss@iris.test", roles=("student", "owner"))
            async with harness.sessions() as session, session.begin():
                session.add(
                    AccountDeletionRequest(
                        user_id=uuid4(), status="in_progress", requested_at=START, stalled_at=START
                    )
                )
            response = await harness.client.get(
                "/api/v1/admin/attention/identity", headers=as_user(owner, "owner")
            )
            assert response.status_code == 200
            kinds = {item["kind"]: item for item in response.json()["items"]}
            assert kinds["account_deletion_stalled"]["count"] == 1

    asyncio.run(scenario())


def test_a_payment_still_being_confirmed_defers_the_request(
    database_url: str, services: FakeServices
) -> None:
    async def scenario() -> None:
        async with api_with_services(database_url, services, real_auth=True) as harness:
            user_id, headers = await _signed_in_student(harness)
            await _start(harness, headers)
            services["commerce"].erase_results = [409, 409]

            for hours in range(0, 12):
                await _run_job(harness, services, START + timedelta(hours=hours))
            (request,) = await _requests(harness)
            # Two deferrals never count as failed attempts or stall the request ...
            assert request.status == "completed"
            commerce_calls = [e for e in services.log if e[0] == "commerce"]
            assert len(commerce_calls) == 3  # 409, 409, then 204 once the outcome is known
            assert request.stalled_at is None
            async with harness.sessions() as session:
                assert await session.get(User, user_id) is None

    asyncio.run(scenario())


def test_deferral_does_not_run_later_steps(database_url: str, services: FakeServices) -> None:
    async def scenario() -> None:
        async with api_with_services(database_url, services, real_auth=True) as harness:
            _, headers = await _signed_in_student(harness)
            await _start(harness, headers)
            services["commerce"].erase_results = [409]
            await _run_job(harness, services, START)
            assert [(name, kind) for name, kind, _ in services.log] == [("commerce", "erase")]
            (request,) = await _requests(harness)
            assert request.status == "in_progress" and request.stalled_at is None
            assert request.steps["commerce"]["attempts"] == 0
            assert request.steps["commerce"]["last_error_code"] == "payment_pending"

    asyncio.run(scenario())
