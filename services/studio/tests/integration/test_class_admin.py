"""Booked-class changes, teacher class cancellation, and attendance (US3/AC8, AC11–12, AC18).

Covers FR-010/FR-018 and SC-019/SC-021/SC-026 at the studio API and database boundary:
reviewed changes and the capacity floor, cancellation with one compensation request per
paid or pass booking, idempotent retries, waitlist expiry, and attendance scope.
"""

import asyncio
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from fixtures.booking_api import add_class, booking_api, headers, key, migrated_url
from fixtures.planning import add_location
from sqlalchemy import select

from studio.events.outbox import OutboxEvent
from studio.models import AttendanceRecord, Booking, SettlementRequest, WaitlistEntry


@pytest.fixture
def database_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url("sqlite", tmp_path, monkeypatch)


def run(coroutine):
    asyncio.run(coroutine)


async def add_booking(
    sessions, class_id: UUID, *, settlement: str | None = "free", status: str = "confirmed"
) -> UUID:
    """Insert an active booking for a fresh student with the given settlement type."""
    booking_id = uuid4()
    async with sessions() as session, session.begin():
        session.add(
            Booking(
                id=booking_id,
                class_session_id=class_id,
                student_user_id=uuid4(),
                status=status,
                price_minor=0 if settlement in ("free", None) else 1500,
                currency="EUR",
                settlement_type=settlement,
                payment_reference=uuid4() if settlement == "payment" else None,
                pass_reference=uuid4() if settlement == "pass" else None,
                idempotency_key=key(),
                confirmed_at=datetime.now(UTC) if status == "confirmed" else None,
                expires_at=(
                    datetime.now(UTC) + timedelta(minutes=10)
                    if status == "pending_payment"
                    else None
                ),
                version=1,
            )
        )
    return booking_id


async def add_waiter(sessions, class_id: UUID) -> UUID:
    entry_id = uuid4()
    async with sessions() as session, session.begin():
        session.add(
            WaitlistEntry(
                id=entry_id,
                class_session_id=class_id,
                student_user_id=uuid4(),
                status="waiting",
                idempotency_key=key(),
                rank=1,
                version=1,
                created_at=datetime.now(UTC),
            )
        )
    return entry_id


async def events(sessions, event_type: str) -> list[OutboxEvent]:
    async with sessions() as session:
        rows = await session.scalars(
            select(OutboxEvent).where(OutboxEvent.event_type == event_type)
        )
        return list(rows.all())


def teacher(user_id: UUID, idempotency: str | None = None) -> dict[str, str]:
    return headers(user_id, idempotency, roles="professor")


def owner(user_id: UUID, idempotency: str | None = None) -> dict[str, str]:
    return headers(user_id, idempotency, roles="owner")


def test_booked_time_change_requires_review_and_notifies_each_booked_student(
    database_url: str,
) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            prof = uuid4()
            class_id = await add_class(sessions, teacher_id=prof)
            first = await add_booking(sessions, class_id)
            second = await add_booking(sessions, class_id, settlement="payment")
            new_start = (datetime.now(UTC) + timedelta(days=4)).replace(microsecond=0)
            room = await add_location(sessions, "Room 2")

            proposed = await client.patch(
                f"/api/v1/classes/{class_id}",
                json={
                    "startsAt": new_start.isoformat(),
                    "endsAt": (new_start + timedelta(hours=1)).isoformat(),
                    "locationId": str(room),
                },
                headers={**teacher(prof), "If-Match": '"1"'},
            )
            assert proposed.status_code == 200
            proposal = proposed.json()
            assert proposal["affectedBookingCount"] == 2
            assert proposal["status"] == "pending_confirmation"
            # Nothing changes and nobody is told until the professor confirms.
            assert await events(sessions, "studio.booking.class_changed") == []

            confirmed = await client.post(
                f"/api/v1/classes/{class_id}/change-proposals/{proposal['id']}/confirm",
                headers=teacher(prof),
            )
            assert confirmed.status_code == 200
            assert confirmed.json()["location"] == "Room 2"

            public = await events(sessions, "studio.class.updated")
            assert public[-1].data == {"changeCategories": ["location", "time"]}
            notices = await events(sessions, "studio.booking.class_changed")
            assert {event.aggregate_id for event in notices} == {first, second}
            for event in notices:
                assert set(event.data) == {"studentId", "classId", "teacherId", "changeCategories"}
                assert event.data["classId"] == str(class_id)
                assert event.data["teacherId"] == str(prof)
                assert event.data["changeCategories"] == ["location", "time"]

            # Re-confirming the same proposal is a no-op and notifies nobody again.
            again = await client.post(
                f"/api/v1/classes/{class_id}/change-proposals/{proposal['id']}/confirm",
                headers=teacher(prof),
            )
            assert again.status_code == 200
            assert len(await events(sessions, "studio.booking.class_changed")) == 2

    run(scenario())


def test_booked_capacity_change_is_reviewed_and_floored_at_active_bookings(
    database_url: str,
) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            prof = uuid4()
            class_id = await add_class(sessions, teacher_id=prof, capacity=5)
            for _ in range(3):
                await add_booking(sessions, class_id)

            too_small = await client.patch(
                f"/api/v1/classes/{class_id}",
                json={"capacity": 2},
                headers={**teacher(prof), "If-Match": '"1"'},
            )
            assert too_small.status_code == 409

            proposed = await client.patch(
                f"/api/v1/classes/{class_id}",
                json={"capacity": 3},
                headers={**teacher(prof), "If-Match": '"1"'},
            )
            assert proposed.status_code == 200
            assert proposed.json()["affectedBookingCount"] == 3

            # Another booking arrives before confirmation; the floor is re-checked.
            await add_booking(sessions, class_id)
            rejected = await client.post(
                f"/api/v1/classes/{class_id}/change-proposals/{proposed.json()['id']}/confirm",
                headers=teacher(prof),
            )
            assert rejected.status_code == 409
            detail = await client.get(f"/api/v1/classes/{class_id}")
            assert detail.json()["capacity"] == 5
            assert await events(sessions, "studio.booking.class_changed") == []

    run(scenario())


def test_unbooked_change_applies_immediately_without_student_notices(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            prof = uuid4()
            class_id = await add_class(sessions, teacher_id=prof)
            garden = await add_location(sessions, "Garden")
            response = await client.patch(
                f"/api/v1/classes/{class_id}",
                json={"locationId": str(garden)},
                headers={**teacher(prof), "If-Match": '"1"'},
            )
            assert response.status_code == 200
            assert response.json()["location"] == "Garden"
            assert await events(sessions, "studio.booking.class_changed") == []

    run(scenario())


def test_class_cancellation_requests_one_compensation_per_settled_booking(
    database_url: str,
) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            prof = uuid4()
            # Within 24 hours: the student cutoff must not apply to studio cancellation.
            class_id = await add_class(sessions, teacher_id=prof, starts_in=timedelta(hours=2))
            paid = await add_booking(sessions, class_id, settlement="payment")
            pass_booking = await add_booking(sessions, class_id, settlement="pass")
            free = await add_booking(sessions, class_id)
            pending = await add_booking(
                sessions, class_id, settlement=None, status="pending_payment"
            )
            waiter = await add_waiter(sessions, class_id)

            unacknowledged = await client.post(
                f"/api/v1/classes/{class_id}/cancel",
                json={"reason": "Teacher unwell"},
                headers=teacher(prof, key()),
            )
            assert unacknowledged.status_code == 422

            idempotency = key()
            body = {"acknowledgeAffectedStudents": True, "reason": "Teacher unwell"}
            first = await client.post(
                f"/api/v1/classes/{class_id}/cancel", json=body, headers=teacher(prof, idempotency)
            )
            assert first.status_code == 202
            summary = first.json()
            assert summary["affectedBookingCount"] == 4
            assert summary["refundCount"] == 1
            assert summary["passRestorationCount"] == 1

            retry = await client.post(
                f"/api/v1/classes/{class_id}/cancel", json=body, headers=teacher(prof, idempotency)
            )
            assert retry.status_code == 202
            assert retry.json() == summary

            async with sessions() as session:
                requests = list((await session.scalars(select(SettlementRequest))).all())
                assert sorted((r.booking_id, r.compensation) for r in requests) == sorted(
                    [(paid, "refund_payment"), (pass_booking, "restore_pass_session")]
                )
                assert all(r.reason == "class_cancellation" for r in requests)
                for booking_id in (paid, pass_booking, free, pending):
                    booking = await session.get(Booking, booking_id)
                    assert booking.status == "cancelled"
                    assert booking.cancel_reason == "class_cancellation"
                entry = await session.get(WaitlistEntry, waiter)
                assert entry.status == "expired"

            cancelled = await events(sessions, "studio.booking.cancelled")
            assert len(cancelled) == 4
            assert len(await events(sessions, "studio.class.cancelled")) == 1

            status = await client.get(
                f"/api/v1/classes/{class_id}/cancellation", headers=owner(uuid4())
            )
            assert status.status_code == 200
            assert status.json()["status"] == "processing"

    run(scenario())


def test_booked_class_cannot_be_archived_before_cancellation(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            prof = uuid4()
            class_id = await add_class(sessions, teacher_id=prof)
            await add_booking(sessions, class_id)
            archived = await client.delete(
                f"/api/v1/classes/{class_id}", headers={**teacher(prof), "If-Match": '"1"'}
            )
            assert archived.status_code == 409

    run(scenario())


def test_attendance_is_limited_to_the_teacher_and_owner_after_start(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            prof, other, studio_owner = uuid4(), uuid4(), uuid4()
            started = await add_class(sessions, teacher_id=prof, starts_in=timedelta(minutes=-10))
            upcoming = await add_class(sessions, teacher_id=prof)
            first = await add_booking(sessions, started)
            second = await add_booking(sessions, started, settlement="pass")
            future_booking = await add_booking(sessions, upcoming)

            records = {
                "records": [
                    {"bookingId": str(first), "status": "attended"},
                    {"bookingId": str(second), "status": "absent"},
                ]
            }
            denied = await client.put(
                f"/api/v1/classes/{started}/attendance", json=records, headers=teacher(other)
            )
            assert denied.status_code == 403

            saved = await client.put(
                f"/api/v1/classes/{started}/attendance", json=records, headers=teacher(prof)
            )
            assert saved.status_code == 200
            assert {(r["bookingId"], r["status"]) for r in saved.json()["records"]} == {
                (str(first), "attended"),
                (str(second), "absent"),
            }

            corrected = await client.put(
                f"/api/v1/classes/{started}/attendance",
                json={"records": [{"bookingId": str(second), "status": "attended"}]},
                headers=owner(studio_owner),
            )
            assert corrected.status_code == 200

            early = await client.put(
                f"/api/v1/classes/{upcoming}/attendance",
                json={"records": [{"bookingId": str(future_booking), "status": "attended"}]},
                headers=teacher(prof),
            )
            assert early.status_code == 409

            async with sessions() as session:
                rows = {
                    r.booking_id: (r.status, r.recorded_by_user_id)
                    for r in (await session.scalars(select(AttendanceRecord))).all()
                }
            assert rows == {first: ("attended", prof), second: ("attended", studio_owner)}

            roster = await client.get(f"/api/v1/classes/{started}/roster", headers=teacher(prof))
            assert roster.status_code == 200
            assert len(await events(sessions, "studio.attendance.updated")) == 2

    run(scenario())


def test_owner_updates_studio_identity_and_professor_is_denied(database_url: str) -> None:
    """FR-001/FR-009: the settings screen's PATCH reaches the public studio profile."""

    async def scenario() -> None:
        async with booking_api(database_url) as (client, _sessions):
            changes = {
                "name": "Iris Yoga",
                "description": "Hatha and vinyasa in the old town.",
                "location": {"address": "1 rue des Fleurs", "postalCode": "75001", "city": "Paris"},
            }
            denied = await client.patch(
                "/api/v1/admin/studio", json=changes, headers=teacher(uuid4())
            )
            assert denied.status_code == 403

            updated = await client.patch(
                "/api/v1/admin/studio", json=changes, headers=owner(uuid4())
            )
            assert updated.status_code == 200
            public = (await client.get("/api/v1/studio")).json()
            assert public["name"] == "Iris Yoga"
            assert public["location"] == changes["location"]

    run(scenario())


class _WorkloadVerifier:
    """Accepts `service:<name>:<operation>` tokens so `require_service` runs its real checks."""

    def verify_access_token(self, token: str) -> dict:
        import jwt

        kind, _, rest = token.partition(":")
        service, _, operation = rest.partition(":")
        if kind != "service" or not service:
            raise jwt.InvalidTokenError("not a workload token")
        now = datetime.now(UTC)
        return {
            "sub": f"service:{service}",
            "client_id": service,
            "token_use": "service",
            "iat": now.timestamp(),
            "exp": (now + timedelta(minutes=4)).timestamp(),
            "scope": operation,
        }


def test_offboarding_blocks_only_on_booked_classes_and_cancels_the_rest(
    database_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """FR-019/SC-020: unbooked future classes leave the schedule when revocation completes."""
    from studio.main import app

    monkeypatch.setattr(app.state, "workload_token_verifier", _WorkloadVerifier(), raising=False)
    read = {"Authorization": "Bearer service:identity:studio.teachers.read"}
    offboard = {"Authorization": "Bearer service:identity:studio.teachers.offboard"}

    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            prof = uuid4()
            booked = await add_class(sessions, teacher_id=prof)
            await add_booking(sessions, booked)
            unbooked = await add_class(sessions, teacher_id=prof, starts_in=timedelta(days=5))
            await add_class(sessions, teacher_id=uuid4())  # someone else's class
            base = f"/internal/v1/studio/teachers/{prof}"

            listed = await client.post(f"{base}/unresolved-classes", headers=read)
            assert listed.status_code == 200
            assert [item["id"] for item in listed.json()["items"]] == [str(booked)]

            wrong_scope = await client.post(f"{base}/cancel-unbooked-classes", headers=read)
            assert wrong_scope.status_code == 403
            blocked = await client.post(f"{base}/cancel-unbooked-classes", headers=offboard)
            assert blocked.status_code == 409
            assert (await client.get(f"/api/v1/classes/{unbooked}")).json()["status"] == (
                "scheduled"
            )

            # The owner reassigns the booked class; nothing then blocks revocation.
            async with sessions() as session, session.begin():
                from studio.models import ClassSession

                (await session.get(ClassSession, booked)).teacher_user_id = uuid4()
            assert (await client.post(f"{base}/unresolved-classes", headers=read)).json()[
                "items"
            ] == []

            done = await client.post(f"{base}/cancel-unbooked-classes", headers=offboard)
            assert done.status_code == 200
            assert done.json() == {"cancelledCount": 1}
            again = await client.post(f"{base}/cancel-unbooked-classes", headers=offboard)
            assert again.json() == {"cancelledCount": 0}
            public_ids = {
                item["id"] for item in (await client.get("/api/v1/classes")).json()["items"]
            }
            assert str(unbooked) not in public_ids
            assert len(await events(sessions, "studio.class.cancelled")) == 1

    run(scenario())


# Feature 004 (US1, T019): locations, the 12-hour maximum, and translatable problem codes.
def _class_body(**overrides) -> dict:
    start = (datetime.now(UTC) + timedelta(days=5)).replace(microsecond=0)
    body = {
        "title": "Flow",
        "startsAt": start.isoformat(),
        "endsAt": (start + timedelta(hours=1)).isoformat(),
        "capacity": 10,
    }
    body.update(overrides)
    return body


def test_planning_create_validates_location_times_and_teacher(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            boss, prof = uuid4(), uuid4()
            room = await add_location(sessions, "Salle 1")
            closed = await add_location(sessions, "Salle 9", status="inactive")

            created = await client.post(
                "/api/v1/classes", json=_class_body(locationId=str(room)), headers=owner(boss)
            )
            assert created.status_code == 201
            assert created.json()["locationId"] == str(room)
            assert created.json()["location"] == "Salle 1"
            # The owner teaches by default.
            assert created.json()["teacherId"] == str(boss)

            async def problem(body: dict, who: dict) -> tuple[int, str, str | None]:
                response = await client.post("/api/v1/classes", json=body, headers=who)
                payload = response.json()
                return response.status_code, payload.get("code"), payload.get("field")

            start = datetime.fromisoformat(_class_body()["startsAt"])
            assert await problem(_class_body(locationId=str(closed)), owner(boss)) == (
                422,
                "class.location_inactive",
                "locationId",
            )
            assert await problem(
                _class_body(endsAt=(start + timedelta(hours=12, minutes=5)).isoformat()),
                owner(boss),
            ) == (422, "class.duration_too_long", "duration")
            past = datetime.now(UTC) - timedelta(hours=2)
            assert await problem(
                _class_body(
                    startsAt=past.isoformat(), endsAt=(past + timedelta(hours=1)).isoformat()
                ),
                owner(boss),
            ) == (422, "class.start_in_past", "startsAt")
            assert await problem(_class_body(endsAt=start.isoformat()), owner(boss)) == (
                422,
                "class.end_before_start",
                "duration",
            )
            assert await problem(_class_body(teacherId=str(uuid4())), teacher(prof)) == (
                403,
                "class.teacher_not_allowed",
                "teacherId",
            )
            assert await problem(_class_body(title=""), owner(boss)) == (
                422,
                "class.title_required",
                "title",
            )
            assert await problem(_class_body(capacity=0), owner(boss)) == (
                422,
                "class.capacity_too_low",
                "capacity",
            )
            assert await problem(_class_body(priceMinor=-1), owner(boss)) == (
                422,
                "class.price_negative",
                "priceMinor",
            )

    run(scenario())


def test_planning_update_reports_stale_version_code(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            prof = uuid4()
            class_id = await add_class(sessions, teacher_id=prof)
            stale = await client.patch(
                f"/api/v1/classes/{class_id}",
                json={"title": "Calm"},
                headers={**teacher(prof), "If-Match": '"7"'},
            )
            assert stale.status_code == 412
            assert stale.json()["code"] == "class.stale_version"

    run(scenario())
