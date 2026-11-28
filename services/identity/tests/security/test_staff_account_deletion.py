"""Staff cannot delete their account (002 FR-062, 007 FR-048): refused, nothing changes."""

import asyncio
from collections.abc import Iterator
from datetime import UTC, datetime
from pathlib import Path
from uuid import UUID

import pytest
from fixtures.identity_api import Harness, add_web_session, migrated_url
from fixtures.personal_data import FakeServices, api_with_services
from iris_security.principal import SESSION_COOKIE_NAME
from sqlalchemy import select

from identity.models import (
    AccountDeletionRequest,
    AgreementAcceptance,
    ApplicationSession,
    RoleAssignment,
    User,
)


@pytest.fixture
def database_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url("sqlite", tmp_path, monkeypatch)


async def _signed_in(harness: Harness, roles: tuple[str, ...]) -> tuple[UUID, dict[str, str]]:
    user_id = await harness.add_user(f"{'-'.join(roles)}@iris.test", roles=roles)
    async with harness.sessions() as session, session.begin():
        session.add(
            AgreementAcceptance(
                user_id=user_id,
                agreement_version=1,
                accepted_at=datetime(2026, 10, 20, 9, 0, tzinfo=UTC),
                method="person",
            )
        )
    web = await add_web_session(harness.sessions, user_id)
    return user_id, {"Cookie": f"{SESSION_COOKIE_NAME}={web.cookie}", "X-CSRF-Token": web.csrf}


async def _snapshot(harness: Harness, user_id: UUID) -> tuple:
    async with harness.sessions() as session:
        user = await session.get(User, user_id)
        requests = list(await session.scalars(select(AccountDeletionRequest)))
        roles = sorted(
            r.role for r in await session.scalars(select(RoleAssignment).filter_by(user_id=user_id))
        )
        sessions = list(await session.scalars(select(ApplicationSession)))
        return (
            user.status,
            user.email,
            user.display_name,
            requests,
            roles,
            [s.revoked_at for s in sessions],
        )


@pytest.mark.parametrize(
    "roles",
    [("owner",), ("professor",), ("student", "owner"), ("student", "professor")],
)
def test_staff_deletion_is_refused_and_changes_nothing(
    database_url: str, roles: tuple[str, ...]
) -> None:
    async def scenario() -> None:
        async with api_with_services(database_url, FakeServices(), real_auth=True) as harness:
            user_id, headers = await _signed_in(harness, roles)
            before = await _snapshot(harness, user_id)
            for phrase in ("SUPPRIMER", "DELETE", ""):
                response = await harness.client.post(
                    "/api/v1/me/deletion", json={"confirmationPhrase": phrase}, headers=headers
                )
                assert response.status_code == 409, response.text
                assert response.json()["code"] == "privacy.deletion_role_conflict"
            assert await _snapshot(harness, user_id) == before
            assert before[0] == "active" and before[3] == []
            # The session is still live.
            assert (await harness.client.get("/api/v1/me", headers=headers)).status_code == 200

    asyncio.run(scenario())


def test_student_only_deletion_is_allowed(database_url: str) -> None:
    async def scenario() -> None:
        async with api_with_services(database_url, FakeServices(), real_auth=True) as harness:
            user_id, headers = await _signed_in(harness, ("student",))
            response = await harness.client.post(
                "/api/v1/me/deletion", json={"confirmationPhrase": "SUPPRIMER"}, headers=headers
            )
            assert response.status_code == 202, response.text
            async with harness.sessions() as session:
                assert len(list(await session.scalars(select(AccountDeletionRequest)))) == 1
                assert (await session.get(User, user_id)).status == "disabled"

    asyncio.run(scenario())
