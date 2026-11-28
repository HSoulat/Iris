"""Feature 007 US1 (FR-011, FR-014 to FR-016c): roster header and attendance recording.

Runs at the studio API and database boundary. A fixed clock is injected through the
``get_now`` dependency so the window edges can be hit exactly.
"""

import asyncio
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from fixtures.booking_api import booking_api, migrated_url
from fixtures.planning import add_planning_booking, add_planning_class, teacher_headers
from sqlalchemy import select

from studio.api.rosters import get_now
from studio.api.support_actions import get_audit
from studio.domain.attendance import attendance_window_end
from studio.main import app
from studio.models import AttendanceRecord, Booking, ClassSession, SettlementRequest
from studio.observability import registry

STARTS = datetime(2026, 3, 3, 18, 30, tzinfo=UTC)  # ends 19:30 UTC, a Tuesday
ENDS = STARTS + timedelta(hours=1)
DURING = STARTS + timedelta(minutes=30)
WINDOW_END = attendance_window_end(ENDS, "Europe/Paris")


@pytest.fixture
def database_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url("sqlite", tmp_path, monkeypatch)


def run(coroutine):
    asyncio.run(coroutine)


class _Audit:
    async def record_audit(self, event_type, *, actor_id, request_id, metadata) -> None:
        return None


@pytest.fixture(autouse=True)
def _audit_stub() -> Iterator[None]:
    """The identity audit write is covered in the security suite; here it just succeeds."""
    app.dependency_overrides[get_audit] = lambda: _Audit()
    yield
    app.dependency_overrides.pop(get_audit, None)


def at(moment: datetime) -> None:
    app.dependency_overrides[get_now] = lambda: moment


def body(*pairs: tuple[UUID, str]) -> dict:
    return {"records": [{"bookingId": str(b), "status": s} for b, s in pairs]}


def saves(outcome: str, role: str) -> float:
    value = registry.get_sample_value(
        "iris_studio_attendance_saves_total", {"outcome": outcome, "role": role}
    )
    return value or 0.0


async def setup(sessions, teacher: UUID, bookings: int = 2, **kwargs):
    class_id = await add_planning_class(
        sessions, teacher_id=teacher, starts_at=kwargs.pop("starts_at", STARTS), **kwargs
    )
    return class_id, [await add_planning_booking(sessions, class_id) for _ in range(bookings)]


async def marks(sessions) -> dict[UUID, str]:
    async with sessions() as session:
        rows = (await session.scalars(select(AttendanceRecord))).all()
        return {row.booking_id: row.status for row in rows}


async def attendance_version(sessions, class_id: UUID) -> int:
    async with sessions() as session:
        return (await session.get(ClassSession, class_id)).attendance_version


def test_roster_has_class_header_status_and_etag(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            prof = uuid4()
            class_id, (first, second) = await setup(sessions, prof, title="Flow")
            at(DURING)
            await client.put(
                f"/api/v1/classes/{class_id}/attendance",
                json=body((first, "attended")),
                headers=teacher_headers(prof),
            )
            response = await client.get(
                f"/api/v1/classes/{class_id}/roster", headers=teacher_headers(prof)
            )
            assert response.status_code == 200
            data = response.json()
            header = data["class"]
            assert header["id"] == str(class_id)
            assert header["title"] == {"fr": "Flow", "en": None}
            assert header["status"] == "scheduled"
            assert header["startsAt"].startswith("2026-03-03T18:30")
            assert header["endsAt"].startswith("2026-03-03T19:30")
            assert header["attendanceEditableUntil"].startswith(
                WINDOW_END.strftime("%Y-%m-%dT%H:%M")
            )
            assert header["readOnlyReason"] is None
            assert datetime.fromisoformat(header["attendanceOpensAt"].replace("Z", "+00:00")) == (
                STARTS - timedelta(minutes=30)
            )
            statuses = {a["bookingId"]: a["attendanceStatus"] for a in data["attendees"]}
            assert statuses == {str(first): "attended", str(second): None}
            assert response.headers["ETag"] == '"1"'

            owner = await client.get(
                f"/api/v1/classes/{class_id}/roster",
                headers=teacher_headers(uuid4(), owner=True),
            )
            assert owner.json()["class"]["attendanceEditableUntil"] is None

    run(scenario())


def test_read_only_reasons(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            prof = uuid4()
            class_id, _ = await setup(sessions, prof)
            cancelled, _ = await setup(sessions, prof, status="cancelled")
            url = f"/api/v1/classes/{class_id}/roster"

            async def reason(path: str, headers: dict) -> str | None:
                return (await client.get(path, headers=headers)).json()["class"]["readOnlyReason"]

            at(STARTS - timedelta(minutes=31))
            assert await reason(url, teacher_headers(prof)) == "not_started"
            assert await reason(url, teacher_headers(uuid4(), owner=True)) == "not_started"
            at(STARTS - timedelta(minutes=30))
            assert await reason(url, teacher_headers(prof)) is None
            at(WINDOW_END)
            assert await reason(url, teacher_headers(prof)) is None
            at(WINDOW_END + timedelta(seconds=1))
            assert await reason(url, teacher_headers(prof)) == "window_closed"
            assert await reason(url, teacher_headers(uuid4(), owner=True)) is None
            at(DURING)
            cancelled_url = f"/api/v1/classes/{cancelled}/roster"
            assert await reason(cancelled_url, teacher_headers(prof)) == "cancelled"

    run(scenario())


def test_recording_counts_versions_and_etags(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            prof = uuid4()
            class_id, (first, second) = await setup(sessions, prof)
            url = f"/api/v1/classes/{class_id}/attendance"
            at(DURING)
            headers = {**teacher_headers(prof), "If-Match": '"0"'}

            saved = await client.put(
                url, json=body((first, "attended"), (second, "absent")), headers=headers
            )
            assert saved.status_code == 200, saved.text
            data = saved.json()
            assert (data["attended"], data["absent"], data["skipped"]) == (1, 1, [])
            assert saved.headers["ETag"] == '"1"'
            assert await marks(sessions) == {first: "attended", second: "absent"}
            assert await attendance_version(sessions, class_id) == 1

            # The next part carries the ETag of the previous response (FR-011).
            again = await client.put(
                url,
                json=body((first, "absent")),
                headers={**teacher_headers(prof), "If-Match": saved.headers["ETag"]},
            )
            assert again.status_code == 200
            assert again.headers["ETag"] == '"2"'

            # A request that changes nothing leaves the version alone.
            same = await client.put(
                url,
                json=body((first, "absent")),
                headers={**teacher_headers(prof), "If-Match": '"2"'},
            )
            assert same.status_code == 200
            assert same.headers["ETag"] == '"2"'
            assert await attendance_version(sessions, class_id) == 2

    run(scenario())


def test_stale_if_match_is_refused_and_writes_nothing(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            prof = uuid4()
            class_id, (first, second) = await setup(sessions, prof)
            url = f"/api/v1/classes/{class_id}/attendance"
            at(DURING)
            await client.put(
                url,
                json=body((first, "attended")),
                headers={**teacher_headers(prof), "If-Match": '"0"'},
            )
            before = saves("conflict", "professor")
            stale = await client.put(
                url,
                json=body((first, "absent"), (second, "attended")),
                headers={**teacher_headers(prof), "If-Match": '"0"'},
            )
            assert stale.status_code == 412
            assert stale.json()["code"] == "attendance_version_conflict"
            assert stale.headers["ETag"] == '"1"'
            assert await marks(sessions) == {first: "attended"}
            assert await attendance_version(sessions, class_id) == 1
            assert saves("conflict", "professor") == before + 1

    run(scenario())


def test_missing_if_match_is_accepted_and_counted(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            prof = uuid4()
            class_id, (first, _) = await setup(sessions, prof)
            at(DURING)
            before = saves("no_version", "professor")
            response = await client.put(
                f"/api/v1/classes/{class_id}/attendance",
                json=body((first, "attended")),
                headers=teacher_headers(prof),
            )
            assert response.status_code == 200
            assert saves("no_version", "professor") == before + 1

    run(scenario())


def test_cancelled_and_pending_rows_are_skipped_others_saved(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            prof = uuid4()
            class_id, (ok, cancelled, pending) = await setup(sessions, prof, bookings=3)
            async with sessions() as session, session.begin():
                (await session.get(Booking, cancelled)).status = "cancelled"
                waiting = await session.get(Booking, pending)
                waiting.status = "pending_payment"
                waiting.expires_at = STARTS + timedelta(days=1)
            at(DURING)
            response = await client.put(
                f"/api/v1/classes/{class_id}/attendance",
                json=body((ok, "attended"), (cancelled, "attended"), (pending, "absent")),
                headers=teacher_headers(prof),
            )
            assert response.status_code == 200, response.text
            data = response.json()
            assert data["attended"] == 1
            assert {(s["bookingId"], s["reason"]) for s in data["skipped"]} == {
                (str(cancelled), "cancelled"),
                (str(pending), "pending_payment"),
            }
            assert await marks(sessions) == {ok: "attended"}

    run(scenario())


def test_booking_of_another_class_refuses_the_whole_request(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            prof = uuid4()
            class_id, (first, _) = await setup(sessions, prof)
            _, (foreign, _) = await setup(sessions, prof)
            at(DURING)
            response = await client.put(
                f"/api/v1/classes/{class_id}/attendance",
                json=body((first, "attended"), (foreign, "attended")),
                headers=teacher_headers(prof),
            )
            assert response.status_code == 422
            assert response.json()["code"] == "attendance_booking_not_in_class"
            assert response.json()["field"] == "records[1].bookingId"
            assert await marks(sessions) == {}
            assert await attendance_version(sessions, class_id) == 0

    run(scenario())


def test_not_started_and_not_markable_classes_write_nothing(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            prof = uuid4()
            future, (a, _) = await setup(sessions, prof)
            cancelled, (b, _) = await setup(sessions, prof, status="cancelled")
            archived, (c, _) = await setup(sessions, prof, status="archived")
            at(STARTS - timedelta(minutes=31))
            for who in (teacher_headers(prof), teacher_headers(uuid4(), owner=True)):
                early = await client.put(
                    f"/api/v1/classes/{future}/attendance", json=body((a, "attended")), headers=who
                )
                assert early.status_code == 409
                assert early.json()["code"] == "attendance_not_started"
            at(DURING)
            for class_id, booking in ((cancelled, b), (archived, c)):
                refused = await client.put(
                    f"/api/v1/classes/{class_id}/attendance",
                    json=body((booking, "attended")),
                    headers=teacher_headers(prof),
                )
                assert refused.status_code == 409
                assert refused.json()["code"] == "attendance_class_not_markable"
            assert await marks(sessions) == {}

    run(scenario())


def test_attendance_opens_thirty_minutes_before_start(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            prof = uuid4()
            class_id, (a, b) = await setup(sessions, prof)
            for moment, booking in (
                (STARTS - timedelta(minutes=30), a),
                (STARTS - timedelta(minutes=1), b),
            ):
                at(moment)
                saved = await client.put(
                    f"/api/v1/classes/{class_id}/attendance",
                    json=body((booking, "attended")),
                    headers=teacher_headers(prof),
                )
                assert saved.status_code == 200, saved.text
            assert set((await marks(sessions)).values()) == {"attended"}

    run(scenario())


def test_more_than_500_records_are_refused(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            prof = uuid4()
            class_id, _ = await setup(sessions, prof, bookings=0)
            at(DURING)
            response = await client.put(
                f"/api/v1/classes/{class_id}/attendance",
                json=body(*[(uuid4(), "attended") for _ in range(501)]),
                headers=teacher_headers(prof),
            )
            assert response.status_code == 422
            assert await marks(sessions) == {}

    run(scenario())


def test_professor_window_edges(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            prof = uuid4()
            class_id, (first, _) = await setup(sessions, prof)
            url = f"/api/v1/classes/{class_id}/attendance"
            at(WINDOW_END)
            inside = await client.put(
                url, json=body((first, "attended")), headers=teacher_headers(prof)
            )
            assert inside.status_code == 200
            before = saves("window_closed", "professor")
            at(WINDOW_END + timedelta(seconds=1))
            outside = await client.put(
                url, json=body((first, "absent")), headers=teacher_headers(prof)
            )
            assert outside.status_code == 403
            assert outside.json()["code"] == "attendance_window_closed"
            assert await marks(sessions) == {first: "attended"}
            assert saves("window_closed", "professor") == before + 1

            counted = registry.get_sample_value("iris_studio_attendance_owner_overrides_total")
            owner = await client.put(
                url, json=body((first, "absent")), headers=teacher_headers(uuid4(), owner=True)
            )
            assert owner.status_code == 200
            assert await marks(sessions) == {first: "absent"}
            after = registry.get_sample_value("iris_studio_attendance_owner_overrides_total")
            assert (after or 0) == (counted or 0) + 1

    run(scenario())


def test_owner_clears_a_mark_and_professor_cannot(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            prof, owner = uuid4(), uuid4()
            class_id, (first, second) = await setup(sessions, prof)
            url = f"/api/v1/classes/{class_id}/attendance"
            at(DURING)
            await client.put(
                url,
                json=body((first, "attended"), (second, "absent")),
                headers=teacher_headers(prof),
            )
            denied = await client.put(
                url,
                json=body((first, "not_marked"), (second, "attended")),
                headers=teacher_headers(prof),
            )
            assert denied.status_code == 403
            assert denied.json()["code"] == "attendance_clear_owner_only"
            assert await marks(sessions) == {first: "attended", second: "absent"}

            cleared = await client.put(
                url, json=body((first, "not_marked")), headers=teacher_headers(owner, owner=True)
            )
            assert cleared.status_code == 200, cleared.text
            assert cleared.json()["cleared"] == 1
            async with sessions() as session:
                assert (await session.get(Booking, first)).status == "confirmed"
            roster = await client.get(
                f"/api/v1/classes/{class_id}/roster", headers=teacher_headers(owner, owner=True)
            )
            statuses = {a["bookingId"]: a["attendanceStatus"] for a in roster.json()["attendees"]}
            assert statuses[str(first)] is None
            assert statuses[str(second)] == "absent"

    run(scenario())


def test_attendance_never_touches_passes_or_commerce(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            prof = uuid4()
            class_id = await add_planning_class(sessions, teacher_id=prof, starts_at=STARTS)
            booking = await add_planning_booking(sessions, class_id, settlement="pass")
            async with sessions() as session:
                reference = (await session.get(Booking, booking)).pass_reference
            at(DURING)
            response = await client.put(
                f"/api/v1/classes/{class_id}/attendance",
                json=body((booking, "absent")),
                headers=teacher_headers(prof),
            )
            assert response.status_code == 200
            async with sessions() as session:
                row = await session.get(Booking, booking)
                assert (row.pass_reference, row.settlement_type) == (reference, "pass")
                assert (await session.scalars(select(SettlementRequest))).all() == []

    run(scenario())


def test_malformed_if_match_is_a_coded_412(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            prof = uuid4()
            class_id, (first, _) = await setup(sessions, prof)
            at(DURING)
            response = await client.put(
                f"/api/v1/classes/{class_id}/attendance",
                json=body((first, "attended")),
                headers={**teacher_headers(prof), "If-Match": "not-a-version"},
            )
            assert response.status_code == 412
            assert response.json()["code"] == "attendance_version_conflict"
            assert await marks(sessions) == {}

    run(scenario())
