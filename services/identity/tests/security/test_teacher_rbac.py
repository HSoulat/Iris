"""Owner-only identity administration and revoked-account rejection (rbac.md matrix)."""

import asyncio
from collections.abc import Iterator
from datetime import timedelta
from pathlib import Path
from uuid import uuid4

import pytest
from fixtures.identity_api import STUDIO_ID, as_user, identity_api, migrated_url
from sqlalchemy import select

from identity.domain.student_accounts import bearer_status
from identity.models.accounts import User


@pytest.fixture
def database_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url("sqlite", tmp_path, monkeypatch)


OWNER_ONLY = [
    ("post", "/api/v1/teacher-invitations", {"email": "x@iris.test"}),
    ("get", "/api/v1/security/audit-events", None),
    ("get", "/api/v1/admin/attention/identity", None),
]


@pytest.mark.parametrize("roles", ["student", "professor", "student,professor"])
def test_non_owners_are_denied_owner_operations(database_url: str, roles: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            caller = await harness.add_user("caller@iris.test")
            target = await harness.add_user("prof@iris.test", ("professor",))
            requests = [
                *OWNER_ONLY,
                ("post", f"/api/v1/teacher-revocations/{target}/start", None),
                ("post", f"/api/v1/teacher-revocations/{target}/complete", None),
                ("post", f"/api/v1/teachers/{target}/mfa-resets", None),
            ]
            for method, path, body in requests:
                response = await harness.client.request(
                    method, path, json=body, headers=as_user(caller, roles, uuid4().hex)
                )
                assert response.status_code == 403, (path, response.text)
                assert "Owner" in response.json()["detail"]

    asyncio.run(scenario())


def test_anonymous_requests_are_rejected(database_url: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            for method, path, body in OWNER_ONLY:
                response = await harness.client.request(method, path, json=body)
                assert response.status_code == 401

    asyncio.run(scenario())


def test_mfa_reset_is_audited_and_fails_closed_without_a_provider(database_url: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            owner = await harness.add_user("owner@iris.test", ("owner",))
            professor = await harness.add_user("prof@iris.test", ("professor",))
            response = await harness.client.post(
                f"/api/v1/teachers/{professor}/mfa-resets", headers=as_user(owner, "owner")
            )
            assert response.status_code == 503
            audit = await harness.client.get(
                "/api/v1/security/audit-events", headers=as_user(owner, "owner")
            )
            assert [item["eventType"] for item in audit.json()["items"]] == [
                "teacher_mfa_reset.requested"
            ]

    asyncio.run(scenario())


def test_disabled_account_has_no_access_even_with_a_valid_token(database_url: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            student = await harness.add_user("s@iris.test")
            await harness.add_session(student, idle_for=timedelta(minutes=1))
            async with harness.sessions() as session, session.begin():
                user = (await session.scalars(select(User).where(User.id == student))).one()
                user.status = "disabled"
            async with harness.sessions() as session:
                status = await bearer_status(
                    session,
                    identity_subject=f"sub-{student}",
                    provider_session_id="sid-1",
                    studio_id=STUDIO_ID,
                )
            assert status.active is False
            assert status.roles == ()

    asyncio.run(scenario())


def test_attention_requires_recent_mfa(database_url: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            owner = await harness.add_user("owner@iris.test", ("owner",))
            response = await harness.client.get(
                "/api/v1/admin/attention/identity",
                headers={**as_user(owner, "owner"), "X-Test-No-MFA": "1"},
            )
            assert response.status_code == 403

    asyncio.run(scenario())


@pytest.mark.parametrize("roles", ["student", "professor"])
def test_attention_denies_non_owners_and_anonymous(database_url: str, roles: str) -> None:
    async def scenario() -> None:
        path = "/api/v1/admin/attention/identity"
        async with identity_api(database_url) as harness:
            caller = await harness.add_user("caller@iris.test", (roles,))
            denied = await harness.client.get(path, headers=as_user(caller, roles))
            assert denied.status_code == 403
            assert (await harness.client.get(path)).status_code == 401

    asyncio.run(scenario())
