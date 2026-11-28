"""Feature 007 US1 (SC-007): who may record attendance, and the audit trail of owner overrides.

Every denied case asserts that no mark, booking status, version, or audit event changed.
A fixed clock is injected through ``get_now`` to hit the window edges exactly.
"""

import asyncio
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from fixtures.booking_api import booking_api, headers, migrated_url
from fixtures.planning import add_planning_booking, add_planning_class, teacher_headers
from sqlalchemy import select

from studio.api.rosters import get_now
from studio.api.support_actions import get_audit
from studio.domain.attendance import attendance_window_end
from studio.identity_directory import AuditUnavailable
from studio.main import app
from studio.models import AttendanceRecord, Booking, ClassSession

STARTS = datetime(2026, 3, 3, 18, 30, tzinfo=UTC)
ENDS = STARTS + timedelta(hours=1)
DURING = STARTS + timedelta(minutes=30)
WINDOW_END = attendance_window_end(ENDS, "Europe/Paris")
AFTER = WINDOW_END + timedelta(seconds=1)


@pytest.fixture
def database_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url("sqlite", tmp_path, monkeypatch)


class RecordingAudit:
    def __init__(self, fail: bool = False) -> None:
        self.events: list[tuple[str, dict]] = []
        self.fail = fail

    async def record_audit(self, event_type, *, actor_id, request_id, metadata) -> None:
        if self.fail:
            raise AuditUnavailable("down")
        self.events.append((event_type, metadata))

    @property
    def types(self) -> list[str]:
        return [event_type for event_type, _ in self.events]


def use_audit(fail: bool = False) -> RecordingAudit:
    audit = RecordingAudit(fail)
    app.dependency_overrides[get_audit] = lambda: audit
    return audit


def at(moment: datetime) -> None:
    app.dependency_overrides[get_now] = lambda: moment


def body(*pairs: tuple[UUID, str]) -> dict:
    return {"records": [{"bookingId": str(b), "status": s} for b, s in pairs]}


async def setup(sessions, teacher: UUID):
    class_id = await add_planning_class(sessions, teacher_id=teacher, starts_at=STARTS)
    return class_id, [await add_planning_booking(sessions, class_id) for _ in range(2)]


async def state(sessions, class_id: UUID) -> tuple:
    """Marks, booking statuses, and the attendance version: what a denied request must keep."""
    async with sessions() as session:
        marks = {r.booking_id: r.status for r in (await session.scalars(select(AttendanceRecord)))}
        statuses = {b.id: b.status for b in (await session.scalars(select(Booking)))}
        version = (await session.get(ClassSession, class_id)).attendance_version
    return marks, statuses, version


def run(coroutine):
    asyncio.run(coroutine)


def test_unassigned_professor_is_denied_and_nothing_changes(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            class_id, (first, _) = await setup(sessions, uuid4())
            audit = use_audit()
            at(DURING)
            before = await state(sessions, class_id)
            response = await client.put(
                f"/api/v1/classes/{class_id}/attendance",
                json=body((first, "attended")),
                headers=teacher_headers(uuid4()),
            )
            assert response.status_code == 403
            assert await state(sessions, class_id) == before
            assert audit.events == []

    run(scenario())


def test_reassignment_moves_access_to_the_substitute(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            previous, substitute = uuid4(), uuid4()
            class_id, (first, second) = await setup(sessions, previous)
            url = f"/api/v1/classes/{class_id}/attendance"
            use_audit()
            at(DURING)
            saved = await client.put(
                url, json=body((first, "attended")), headers=teacher_headers(previous)
            )
            assert saved.status_code == 200
            async with sessions() as session, session.begin():
                (await session.get(ClassSession, class_id)).teacher_user_id = substitute
            before = await state(sessions, class_id)
            denied = await client.put(
                url, json=body((first, "absent")), headers=teacher_headers(previous)
            )
            assert denied.status_code == 403
            assert await state(sessions, class_id) == before
            assert before[0] == {first: "attended"}  # the saved marks are kept
            allowed = await client.put(
                url, json=body((second, "attended")), headers=teacher_headers(substitute)
            )
            assert allowed.status_code == 200

    run(scenario())


def test_professor_window_edge_and_nothing_written_after_it(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            prof = uuid4()
            class_id, (first, _) = await setup(sessions, prof)
            url = f"/api/v1/classes/{class_id}/attendance"
            audit = use_audit()
            at(WINDOW_END)
            inside = await client.put(
                url, json=body((first, "attended")), headers=teacher_headers(prof)
            )
            assert inside.status_code == 200
            before = await state(sessions, class_id)
            at(AFTER)
            outside = await client.put(
                url, json=body((first, "absent")), headers=teacher_headers(prof)
            )
            assert outside.status_code == 403
            assert outside.json()["code"] == "attendance_window_closed"
            assert await state(sessions, class_id) == before
            assert audit.events == []

    run(scenario())


def test_professor_clear_request_is_refused_as_a_whole(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            prof = uuid4()
            class_id, (first, second) = await setup(sessions, prof)
            url = f"/api/v1/classes/{class_id}/attendance"
            audit = use_audit()
            at(DURING)
            await client.put(url, json=body((first, "attended")), headers=teacher_headers(prof))
            before = await state(sessions, class_id)
            denied = await client.put(
                url,
                json=body((second, "absent"), (first, "not_marked")),
                headers=teacher_headers(prof),
            )
            assert denied.status_code == 403
            assert denied.json()["code"] == "attendance_clear_owner_only"
            assert await state(sessions, class_id) == before
            assert audit.events == []

    run(scenario())


def test_student_and_signed_out_are_denied(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            class_id, (first, _) = await setup(sessions, uuid4())
            url = f"/api/v1/classes/{class_id}/attendance"
            audit = use_audit()
            at(DURING)
            before = await state(sessions, class_id)
            student = await client.put(
                url, json=body((first, "attended")), headers=headers(uuid4())
            )
            assert student.status_code == 403
            anonymous = await client.put(url, json=body((first, "attended")))
            assert anonymous.status_code == 401
            assert await state(sessions, class_id) == before
            assert audit.events == []

    run(scenario())


def test_owner_after_window_writes_one_event_per_request(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            class_id, (first, second) = await setup(sessions, uuid4())
            url = f"/api/v1/classes/{class_id}/attendance"
            owner = teacher_headers(uuid4(), owner=True)
            audit = use_audit()
            at(AFTER)
            changed = await client.put(
                url, json=body((first, "attended"), (second, "absent")), headers=owner
            )
            assert changed.status_code == 200
            assert audit.types == ["attendance.changed_after_window"]
            metadata = audit.events[0][1]
            assert metadata["classId"] == str(class_id)
            assert metadata["changedCount"] == 2
            assert metadata["bookingIds"] == f"{first},{second}"
            assert metadata["states"] == "attended,absent"

            unchanged = await client.put(url, json=body((first, "attended")), headers=owner)
            assert unchanged.status_code == 200
            assert audit.types == ["attendance.changed_after_window"] * 2
            assert audit.events[1][1]["changedCount"] == 0
            assert audit.events[1][1]["bookingIds"] == ""

            # A two-part save is two requests, so two events.
            before = len(audit.events)
            await client.put(url, json=body((first, "absent")), headers=owner)
            await client.put(url, json=body((second, "attended")), headers=owner)
            assert len(audit.events) == before + 2

    run(scenario())


def test_owner_clear_writes_marks_cleared_and_both_events_after_window(
    database_url: str,
) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            class_id, (first, second) = await setup(sessions, uuid4())
            url = f"/api/v1/classes/{class_id}/attendance"
            owner = teacher_headers(uuid4(), owner=True)
            audit = use_audit()
            at(DURING)
            await client.put(url, json=body((first, "attended")), headers=owner)
            assert audit.events == []  # inside the window: no override event
            cleared = await client.put(url, json=body((first, "not_marked")), headers=owner)
            assert cleared.status_code == 200
            assert audit.types == ["attendance.marks_cleared"]
            metadata = audit.events[0][1]
            assert metadata == {
                "classId": str(class_id),
                "clearedCount": 1,
                "bookingIds": str(first),
            }

            at(AFTER)
            await client.put(url, json=body((second, "absent")), headers=owner)
            both = await client.put(
                url, json=body((second, "not_marked"), (first, "attended")), headers=owner
            )
            assert both.status_code == 200
            assert audit.types[1:] == [
                "attendance.changed_after_window",
                "attendance.changed_after_window",
                "attendance.marks_cleared",
            ]

    run(scenario())


def test_audit_outage_refuses_the_save_and_commits_nothing(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            class_id, (first, _) = await setup(sessions, uuid4())
            url = f"/api/v1/classes/{class_id}/attendance"
            owner = teacher_headers(uuid4(), owner=True)
            at(AFTER)
            use_audit(fail=True)
            before = await state(sessions, class_id)
            refused = await client.put(url, json=body((first, "attended")), headers=owner)
            assert refused.status_code == 503
            assert await state(sessions, class_id) == before

    run(scenario())
