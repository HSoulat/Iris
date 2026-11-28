"""Booking API behavior on migrated SQLite and PostgreSQL (FR-004–FR-007, US2)."""

import asyncio
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from fixtures.booking_api import add_class, booking_api, headers, key, migrated_url
from sqlalchemy import func, select

from studio.domain.bookings import capacity_counts, confirm_booking
from studio.models import Booking, ClassSession, SettlementRequest


@pytest.fixture(params=["sqlite", "postgresql"])
def database_url(request, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url(request.param, tmp_path, monkeypatch)


@pytest.fixture
def postgres_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url("postgresql", tmp_path, monkeypatch)


def run(coroutine):
    return asyncio.run(coroutine)


def test_booking_requires_authentication_and_student_role(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            class_id = await add_class(sessions)
            path = f"/api/v1/classes/{class_id}/bookings"
            anonymous = await client.post(path, headers={"Idempotency-Key": key()})
            assert anonymous.status_code == 401
            professor = await client.post(path, headers=headers(uuid4(), key(), "professor"))
            assert professor.status_code == 403
            missing_key = await client.post(path, headers=headers(uuid4()))
            assert missing_key.status_code == 422

    run(scenario())


def test_free_booking_confirms_and_duplicates_are_rejected(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            class_id = await add_class(sessions, price_minor=0)
            alice, first_key = uuid4(), key()
            path = f"/api/v1/classes/{class_id}/bookings"

            created = await client.post(path, headers=headers(alice, first_key))
            assert created.status_code == 201
            assert created.json()["status"] == "confirmed"
            assert created.json()["paymentStatus"] is None

            replay = await client.post(path, headers=headers(alice, first_key))
            assert replay.status_code == 201
            assert replay.json()["id"] == created.json()["id"]

            duplicate = await client.post(path, headers=headers(alice, key()))
            assert duplicate.status_code == 409

            listing = await client.get("/api/v1/bookings", headers=headers(alice))
            assert [item["id"] for item in listing.json()["items"]] == [created.json()["id"]]

    run(scenario())


def test_paid_booking_is_a_short_lived_pending_reservation(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            class_id = await add_class(sessions, price_minor=1500)
            response = await client.post(
                f"/api/v1/classes/{class_id}/bookings", headers=headers(uuid4(), key())
            )
            body = response.json()
            assert response.status_code == 201
            assert body["status"] == "pending_payment"
            assert body["paymentStatus"] == "pending"
            expires = datetime.fromisoformat(body["expiresAt"].replace("Z", "+00:00"))
            assert timedelta(minutes=9) < expires - datetime.now(UTC) <= timedelta(minutes=10)

            async with sessions() as session:
                used = await capacity_counts(session, [class_id], datetime.now(UTC))
            # The unexpired reservation counts against availability.
            assert used[class_id] == 1

    run(scenario())


def test_students_cannot_read_or_cancel_each_others_bookings(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            class_id = await add_class(sessions)
            alice, bob = uuid4(), uuid4()
            booking = (
                await client.post(
                    f"/api/v1/classes/{class_id}/bookings", headers=headers(alice, key())
                )
            ).json()
            read = await client.get(f"/api/v1/bookings/{booking['id']}", headers=headers(bob))
            assert read.status_code == 404
            cancel = await client.post(
                f"/api/v1/bookings/{booking['id']}/cancel", headers=headers(bob, key())
            )
            assert cancel.status_code == 404
            listing = await client.get("/api/v1/bookings", headers=headers(bob))
            assert listing.json()["items"] == []

    run(scenario())


@pytest.mark.parametrize(
    ("starts_in", "outcome", "requests"),
    [
        (timedelta(hours=48), "refund_requested", 1),
        (timedelta(hours=24, minutes=1), "refund_requested", 1),
        (timedelta(hours=23, minutes=59), "no_refund_within_24_hours", 0),
    ],
)
def test_paid_cancellation_applies_the_24_hour_cutoff_once(
    database_url: str, starts_in: timedelta, outcome: str, requests: int
) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            class_id = await add_class(sessions, price_minor=2000, starts_in=starts_in)
            alice = uuid4()
            booking = (
                await client.post(
                    f"/api/v1/classes/{class_id}/bookings", headers=headers(alice, key())
                )
            ).json()
            async with sessions() as session:
                await confirm_booking(
                    session,
                    booking_id=UUID(booking["id"]),
                    settlement_type="payment",
                    settlement_reference=uuid4(),
                    idempotency_key="payment:test",
                )
                await session.commit()

            cancel_key = key()
            first = await client.post(
                f"/api/v1/bookings/{booking['id']}/cancel", headers=headers(alice, cancel_key)
            )
            second = await client.post(
                f"/api/v1/bookings/{booking['id']}/cancel", headers=headers(alice, cancel_key)
            )
            assert first.status_code == second.status_code == 200
            assert first.json()["status"] == "cancelled"
            assert first.json()["cancellationOutcome"] == outcome
            async with sessions() as session:
                count = await session.scalar(select(func.count()).select_from(SettlementRequest))
            assert count == requests

    run(scenario())


def test_cancellation_after_class_start_is_rejected(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            class_id = await add_class(sessions)
            alice = uuid4()
            booking = (
                await client.post(
                    f"/api/v1/classes/{class_id}/bookings", headers=headers(alice, key())
                )
            ).json()
            async with sessions() as session, session.begin():
                item = await session.get(Booking, UUID(booking["id"]))
                started = await session.get(ClassSession, item.class_session_id)
                started.starts_at = datetime.now(UTC) - timedelta(minutes=5)
                # Keep it a real class length (12 h at most, checked on PostgreSQL).
                started.ends_at = datetime.now(UTC) + timedelta(minutes=55)
            response = await client.post(
                f"/api/v1/bookings/{booking['id']}/cancel", headers=headers(alice, key())
            )
            assert response.status_code == 409

    run(scenario())


def test_simultaneous_requests_never_exceed_capacity(postgres_url: str) -> None:
    """Row-locked admission: 30 students race for 5 places (PostgreSQL only)."""

    async def scenario() -> None:
        async with booking_api(postgres_url) as (client, sessions):
            class_id = await add_class(sessions, capacity=5, price_minor=1000)
            students = [uuid4() for _ in range(30)]
            responses = await asyncio.gather(
                *(
                    client.post(
                        f"/api/v1/classes/{class_id}/bookings", headers=headers(user, key())
                    )
                    for user in students
                )
            )
            codes = sorted(response.status_code for response in responses)
            assert codes.count(201) == 5
            assert codes.count(202) == 25
            async with sessions() as session:
                active = await session.scalar(
                    select(func.count()).where(
                        Booking.class_session_id == class_id,
                        Booking.status.in_(("pending_payment", "confirmed")),
                    )
                )
            assert active == 5

    run(scenario())


def test_one_student_racing_for_the_final_place_gets_one_booking(postgres_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(postgres_url) as (client, sessions):
            class_id = await add_class(sessions, capacity=1)
            alice = uuid4()
            responses = await asyncio.gather(
                *(
                    client.post(
                        f"/api/v1/classes/{class_id}/bookings", headers=headers(alice, key())
                    )
                    for _ in range(8)
                )
            )
            codes = [response.status_code for response in responses]
            assert codes.count(201) == 1
            assert set(codes) <= {201, 409}
            async with sessions() as session:
                active = await session.scalar(
                    select(func.count()).where(
                        Booking.class_session_id == class_id,
                        Booking.student_user_id == alice,
                        Booking.status.in_(("pending_payment", "confirmed")),
                    )
                )
            assert active == 1

    run(scenario())


def test_teacher_cannot_book_or_waitlist_their_own_class(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            teacher, other_teacher, student = uuid4(), uuid4(), uuid4()
            roles = "student,professor"
            own = await add_class(sessions, teacher_id=teacher)
            booked = await client.post(
                f"/api/v1/classes/{own}/bookings", headers=headers(teacher, key(), roles)
            )
            assert booked.status_code == 409
            assert booked.json()["code"] == "booking.own_class"

            full = await add_class(sessions, teacher_id=teacher, capacity=1)
            filler = await client.post(
                f"/api/v1/classes/{full}/bookings", headers=headers(student, key())
            )
            assert filler.status_code == 201
            waitlisted = await client.post(
                f"/api/v1/classes/{full}/bookings", headers=headers(teacher, key(), roles)
            )
            assert waitlisted.status_code == 409
            assert waitlisted.json()["code"] == "booking.own_class"

            others = await add_class(sessions, teacher_id=other_teacher)
            allowed = await client.post(
                f"/api/v1/classes/{others}/bookings", headers=headers(teacher, key(), roles)
            )
            assert allowed.status_code == 201
            plain = await client.post(
                f"/api/v1/classes/{own}/bookings", headers=headers(student, key())
            )
            assert plain.status_code == 201

    run(scenario())
