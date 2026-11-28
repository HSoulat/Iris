"""Pass application settlement, restoration on expiry, and ledger idempotency (US2)."""

import asyncio
from collections.abc import Iterator
from pathlib import Path
from uuid import uuid4

import pytest
from fixtures.commerce_api import commerce_api, headers, key, migrated_url, seed_pass
from sqlalchemy import select

from commerce.domain.pass_ledger import balance
from commerce.models import PassLedgerEntry, StudentPass


@pytest.fixture(params=["sqlite", "postgresql"])
def database_url(request, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url(request.param, tmp_path, monkeypatch)


@pytest.fixture
def postgres_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url("postgresql", tmp_path, monkeypatch)


async def _apply(harness, student, booking, pass_id, idempotency_key=None):
    return await harness.client.post(
        f"/api/v1/bookings/{booking}/apply-pass",
        json={"passId": str(pass_id)},
        headers=headers(student, idempotency_key or key()),
    )


def test_pass_application_confirms_and_retries_consume_once(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness:
            alice = uuid4()
            pass_id = await seed_pass(harness.sessions, alice)
            booking = harness.studio.add_booking(alice)
            apply_key = key()
            first = await _apply(harness, alice, booking, pass_id, apply_key)
            retry = await _apply(harness, alice, booking, pass_id, apply_key)
            assert first.status_code == 200
            assert first.json()["status"] == "confirmed"
            assert retry.status_code == 200
            async with harness.sessions() as session:
                assert await balance(session, pass_id) == 1
            listing = await harness.client.get("/api/v1/passes", headers=headers(alice))
            assert listing.json()["items"][0]["remainingSessions"] == 1

    asyncio.run(scenario())


def test_expired_reservation_restores_the_consumed_session_once(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness:
            alice = uuid4()
            pass_id = await seed_pass(harness.sessions, alice, sessions_count=1)
            booking = harness.studio.add_booking(alice)
            harness.studio.reject = True
            apply_key = key()
            first = await _apply(harness, alice, booking, pass_id, apply_key)
            retry = await _apply(harness, alice, booking, pass_id, apply_key)
            assert first.status_code == retry.status_code == 409
            async with harness.sessions() as session:
                assert await balance(session, pass_id) == 1
                restores = (
                    await session.scalars(
                        select(PassLedgerEntry).where(PassLedgerEntry.entry_type == "restore")
                    )
                ).all()
                student_pass = await session.get(StudentPass, pass_id)
            assert len(restores) == 1
            assert student_pass.status == "active"

    asyncio.run(scenario())


def test_cannot_apply_another_students_pass_or_an_empty_pass(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness:
            alice, bob = uuid4(), uuid4()
            alice_pass = await seed_pass(harness.sessions, alice, sessions_count=1)
            bob_booking = harness.studio.add_booking(bob)
            assert (await _apply(harness, bob, bob_booking, alice_pass)).status_code == 404

            first, second = harness.studio.add_booking(alice), harness.studio.add_booking(alice)
            assert (await _apply(harness, alice, first, alice_pass)).status_code == 200
            assert (await _apply(harness, alice, second, alice_pass)).status_code == 409

    asyncio.run(scenario())


def test_concurrent_applications_never_overdraw_a_pass(postgres_url: str) -> None:
    """Two bookings race for the last session; the pass row lock lets only one win."""

    async def scenario() -> None:
        async with commerce_api(postgres_url) as harness:
            alice = uuid4()
            pass_id = await seed_pass(harness.sessions, alice, sessions_count=1)
            bookings = [harness.studio.add_booking(alice) for _ in range(6)]
            responses = await asyncio.gather(
                *(_apply(harness, alice, booking, pass_id) for booking in bookings)
            )
            codes = sorted(response.status_code for response in responses)
            assert codes.count(200) == 1
            assert set(codes) <= {200, 409}
            async with harness.sessions() as session:
                assert await balance(session, pass_id) == 0

    asyncio.run(scenario())
