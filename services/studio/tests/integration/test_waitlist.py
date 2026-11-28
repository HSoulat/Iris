"""FIFO waitlist: insertion when full, promotion, withdrawal, and expiry (US2 AC5–AC7)."""

import asyncio
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from fixtures.booking_api import add_class, booking_api, headers, key, migrated_url

from studio.domain.bookings import confirm_booking, expire_all_overdue


@pytest.fixture(params=["sqlite", "postgresql"])
def database_url(request, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url(request.param, tmp_path, monkeypatch)


async def _book(client, class_id, user):
    return await client.post(f"/api/v1/classes/{class_id}/bookings", headers=headers(user, key()))


async def _entries(client, user):
    return (await client.get("/api/v1/waitlist", headers=headers(user))).json()["items"]


def test_full_class_queues_in_fifo_order_without_reserving_capacity(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            class_id = await add_class(sessions, capacity=1, price_minor=1000)
            holder, first, second = uuid4(), uuid4(), uuid4()
            assert (await _book(client, class_id, holder)).status_code == 201
            queued_first = await _book(client, class_id, first)
            await asyncio.sleep(0.01)  # distinct created_at for an unambiguous FIFO order
            queued_second = await _book(client, class_id, second)
            assert queued_first.status_code == queued_second.status_code == 202
            assert queued_first.json()["status"] == "waiting"
            assert (await _entries(client, first))[0]["queuePosition"] == 1
            assert (await _entries(client, second))[0]["queuePosition"] == 2
            # Joining twice is rejected.
            assert (await _book(client, class_id, first)).status_code == 409

    asyncio.run(scenario())


def test_withdrawal_and_expiry_promote_the_next_waiter(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            class_id = await add_class(sessions, capacity=1, price_minor=1000)
            holder, first, second = uuid4(), uuid4(), uuid4()
            await _book(client, class_id, holder)
            await _book(client, class_id, first)
            await asyncio.sleep(0.01)
            await _book(client, class_id, second)

            # The holder's unpaid reservation expires: the first waiter gets the offer.
            async with sessions() as session:
                await expire_all_overdue(session, datetime.now(UTC) + timedelta(minutes=11))
                await session.commit()
            offer = (await _entries(client, first))[0]
            assert offer["status"] == "offered"
            assert offer["offeredBookingId"] is not None
            assert offer["queuePosition"] is None
            assert (await _entries(client, second))[0]["status"] == "waiting"

            # Withdrawing an offered entry releases the place to the next waiter.
            withdrawn = await client.delete(
                f"/api/v1/waitlist/{offer['id']}", headers=headers(first, key())
            )
            assert withdrawn.status_code == 200
            assert withdrawn.json()["status"] == "withdrawn"
            next_offer = (await _entries(client, second))[0]
            assert next_offer["status"] == "offered"

            # Paying for the offered reservation converts the entry.
            async with sessions() as session:
                await confirm_booking(
                    session,
                    booking_id=UUID(next_offer["offeredBookingId"]),
                    settlement_type="payment",
                    settlement_reference=uuid4(),
                    idempotency_key="payment:offer",
                )
                await session.commit()
            assert (await _entries(client, second))[0]["status"] == "converted"

    asyncio.run(scenario())


def test_waiters_are_served_before_new_direct_bookings(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            class_id = await add_class(sessions, capacity=1, price_minor=0)
            holder, waiter, latecomer = uuid4(), uuid4(), uuid4()
            booking = (await _book(client, class_id, holder)).json()
            await _book(client, class_id, waiter)
            cancelled = await client.post(
                f"/api/v1/bookings/{booking['id']}/cancel", headers=headers(holder, key())
            )
            assert cancelled.status_code == 200
            # The opened place went to the waiter, so the latecomer joins the queue.
            assert (await _entries(client, waiter))[0]["status"] == "offered"
            assert (await _book(client, class_id, latecomer)).status_code == 202

    asyncio.run(scenario())


def test_students_cannot_withdraw_another_students_entry(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            class_id = await add_class(sessions, capacity=1)
            holder, waiter, other = uuid4(), uuid4(), uuid4()
            await _book(client, class_id, holder)
            entry = (await _book(client, class_id, waiter)).json()
            response = await client.delete(
                f"/api/v1/waitlist/{entry['id']}", headers=headers(other, key())
            )
            assert response.status_code == 404

    asyncio.run(scenario())
