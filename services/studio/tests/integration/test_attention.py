"""Studio attention items (FR-025, US4 AS3): counts by kind, scoped for professors."""

import asyncio
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import uuid4

import pytest
from fixtures.booking_api import booking_api, headers, migrated_url

from studio.models import (
    ClassCancellation,
    ClassChangeProposal,
    ClassSession,
    SettlementRequest,
)

PATH = "/api/v1/admin/attention/studio"


@pytest.fixture(params=["sqlite", "postgresql"])
def database_url(request, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url(request.param, tmp_path, monkeypatch)


def _class(teacher) -> ClassSession:
    starts_at = datetime.now(UTC) + timedelta(days=2)
    return ClassSession(
        id=uuid4(),
        teacher_user_id=teacher,
        title="Flow",
        starts_at=starts_at,
        ends_at=starts_at + timedelta(hours=1),
        studio_timezone="Europe/Paris",
        capacity=4,
        created_by_user_id=teacher,
    )


def test_attention_items_by_role(database_url: str) -> None:
    owner, maya, leo = uuid4(), uuid4(), uuid4()
    mine, theirs = _class(maya), _class(leo)
    records = [
        mine,
        theirs,
        ClassChangeProposal(
            class_session_id=mine.id,
            changes={"capacity": 8},
            base_version=1,
            affected_booking_count=2,
            proposed_by_user_id=maya,
        ),
        ClassChangeProposal(
            class_session_id=theirs.id,
            changes={"capacity": 9},
            base_version=1,
            affected_booking_count=1,
            proposed_by_user_id=leo,
        ),
        ClassCancellation(
            class_session_id=theirs.id,
            initiated_by_user_id=owner,
            reason="Illness",
            status="failed",
            idempotency_key=uuid4().hex,
        ),
        SettlementRequest(
            booking_id=uuid4(),
            reason="student_cancellation",
            compensation="restore_pass_session",
            idempotency_key=uuid4().hex,
            status="failed",
        ),
    ]

    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            async with sessions() as session, session.begin():
                # Classes first: PostgreSQL enforces the foreign keys of the rows that follow.
                session.add_all([r for r in records if isinstance(r, ClassSession)])
                await session.flush()
                session.add_all([r for r in records if not isinstance(r, ClassSession)])
            owner_items = (await client.get(PATH, headers=headers(owner, roles="owner"))).json()
            by_kind = {item["kind"]: item for item in owner_items["items"]}
            assert by_kind["change_confirmation_pending"]["count"] == 2
            assert by_kind["class_cancellation_failed"]["severity"] == "critical"
            assert by_kind["pass_restoration_failed"]["count"] == 1
            assert by_kind["pass_restoration_failed"]["target"] == "/admin/bookings"
            assert "class_cancellation_processing" not in by_kind
            for item in owner_items["items"]:
                assert item["count"] >= 1 and item["label"] and item["target"].startswith("/admin")

            maya_items = (await client.get(PATH, headers=headers(maya, roles="professor"))).json()
            assert [(i["kind"], i["count"]) for i in maya_items["items"]] == [
                ("change_confirmation_pending", 1)
            ]
            student = await client.get(PATH, headers=headers(uuid4()))
            assert student.status_code == 403

    asyncio.run(scenario())


def test_attention_professor_own_cancellations_and_denied(database_url: str) -> None:
    owner, maya, leo = uuid4(), uuid4(), uuid4()
    mine, mine2, theirs = _class(maya), _class(maya), _class(leo)
    records = [
        mine,
        mine2,
        theirs,
        ClassCancellation(
            class_session_id=mine.id,
            initiated_by_user_id=maya,
            reason="Illness",
            status="processing",
            idempotency_key=uuid4().hex,
        ),
        ClassCancellation(
            class_session_id=mine2.id,
            initiated_by_user_id=maya,
            reason="Illness",
            status="failed",
            idempotency_key=uuid4().hex,
        ),
        ClassCancellation(
            class_session_id=theirs.id,
            initiated_by_user_id=leo,
            reason="Illness",
            status="processing",
            idempotency_key=uuid4().hex,
        ),
        SettlementRequest(
            booking_id=uuid4(),
            reason="student_cancellation",
            compensation="restore_pass_session",
            idempotency_key=uuid4().hex,
            status="failed",
        ),
    ]

    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            empty = await client.get(PATH, headers=headers(owner, roles="owner"))
            assert empty.status_code == 200 and empty.json() == {"items": []}
            async with sessions() as session, session.begin():
                session.add_all([r for r in records if isinstance(r, ClassSession)])
                await session.flush()
                session.add_all([r for r in records if not isinstance(r, ClassSession)])
            maya_items = (await client.get(PATH, headers=headers(maya, roles="professor"))).json()
            assert {(i["kind"], i["count"]) for i in maya_items["items"]} == {
                ("class_cancellation_failed", 1),
                ("class_cancellation_processing", 1),
            }
            owner_items = (await client.get(PATH, headers=headers(owner, roles="owner"))).json()
            by_kind = {i["kind"]: i["count"] for i in owner_items["items"]}
            assert by_kind["class_cancellation_processing"] == 2
            assert by_kind["pass_restoration_failed"] == 1
            assert (await client.get(PATH)).status_code == 401

    asyncio.run(scenario())
