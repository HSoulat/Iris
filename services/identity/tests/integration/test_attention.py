"""Identity attention items (FR-025, US4 AS3): owner-only counts by kind."""

import asyncio
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import uuid4

import pytest
from fixtures.identity_api import as_user, identity_api, migrated_url

from identity.models.accounts import TeacherInvitation, TeacherRevocation
from identity.models.deletion import AccountDeletionRequest

PATH = "/api/v1/admin/attention/identity"


@pytest.fixture(params=["sqlite", "postgresql"])
def database_url(request, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url(request.param, tmp_path, monkeypatch)


def _invitation(owner, email: str, **values) -> TeacherInvitation:
    return TeacherInvitation(
        email=email,
        token_digest=uuid4().hex,
        invited_by_user_id=owner,
        expires_at=values.pop("expires_at", datetime.now(UTC) + timedelta(days=3)),
        **values,
    )


def test_empty_when_nothing_needs_attention(database_url: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            owner = await harness.add_user("owner@iris.test", ("owner",))
            response = await harness.client.get(PATH, headers=as_user(owner, "owner"))
            assert response.status_code == 200
            assert response.json() == {"items": []}

    asyncio.run(scenario())


def test_attention_items_count_open_work_only(database_url: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            owner = await harness.add_user("owner@iris.test", ("owner",))
            leaving = await harness.add_user("leaving@iris.test", ("professor",))
            gone = await harness.add_user("gone@iris.test")
            now = datetime.now(UTC)
            async with harness.sessions() as session, session.begin():
                session.add_all(
                    [
                        _invitation(owner, "a@iris.test"),
                        _invitation(owner, "b@iris.test"),
                        _invitation(owner, "expired@iris.test", expires_at=now - timedelta(days=1)),
                        _invitation(owner, "used@iris.test", accepted_at=now),
                        _invitation(owner, "revoked@iris.test", revoked_at=now),
                        TeacherRevocation(
                            teacher_user_id=leaving, started_by_user_id=owner, started_at=now
                        ),
                        AccountDeletionRequest(user_id=uuid4(), requested_at=now),
                        AccountDeletionRequest(
                            user_id=gone, requested_at=now, stalled_at=now, status="in_progress"
                        ),
                    ]
                )
            response = await harness.client.get(PATH, headers=as_user(owner, "owner"))
            assert response.status_code == 200
            by_kind = {item["kind"]: item for item in response.json()["items"]}
            assert {k: v["count"] for k, v in by_kind.items()} == {
                "account_deletion_stalled": 1,
                "offboarding_in_progress": 1,
                "invitation_pending": 2,
            }
            assert by_kind["account_deletion_stalled"]["severity"] == "critical"
            for item in by_kind.values():
                assert item["label"] and item["target"].startswith("/admin/")
            assert by_kind["invitation_pending"]["target"] == "/admin/team"

    asyncio.run(scenario())


@pytest.mark.parametrize("roles", ["student", "professor"])
def test_non_owner_is_denied(database_url: str, roles: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            caller = await harness.add_user("caller@iris.test", (roles,))
            response = await harness.client.get(PATH, headers=as_user(caller, roles))
            assert response.status_code == 403
            assert (await harness.client.get(PATH)).status_code == 401

    asyncio.run(scenario())


def test_completed_deletion_is_not_stalled_and_targets_are_admin_routes(
    database_url: str,
) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            owner = await harness.add_user("owner@iris.test", ("owner",))
            now = datetime.now(UTC)
            async with harness.sessions() as session, session.begin():
                session.add_all(
                    [
                        AccountDeletionRequest(
                            user_id=uuid4(),
                            requested_at=now,
                            stalled_at=now,
                            status="completed",
                            completed_at=now,
                        ),
                        AccountDeletionRequest(
                            user_id=uuid4(), requested_at=now, stalled_at=now, status="in_progress"
                        ),
                    ]
                )
            response = await harness.client.get(PATH, headers=as_user(owner, "owner"))
            assert response.json()["items"] == [
                {
                    "kind": "account_deletion_stalled",
                    "count": 1,
                    "severity": "critical",
                    "label": "Account deletions stalled",
                    "target": "/admin/security",
                }
            ]

    asyncio.run(scenario())
