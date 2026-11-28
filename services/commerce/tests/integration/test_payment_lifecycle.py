"""Checkout, provider webhook, settlement, and late-payment refund lifecycle (US2)."""

import asyncio
from collections.abc import Iterator
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from fixtures.commerce_api import (
    async_fake_identity,
    commerce_api,
    headers,
    key,
    migrated_url,
)
from fixtures.support_actions import (
    SETTLEMENT_PATH,
    SpyProvider,
    allow_internal_studio_calls,
    owner,
    refunds_of,
    settled_payment,
)
from sqlalchemy import select

from commerce.models import Payment, Refund


@pytest.fixture(params=["sqlite", "postgresql"])
def database_url(request, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url(request.param, tmp_path, monkeypatch)


async def _checkout(harness, student, booking_id, idempotency_key=None):
    return await harness.client.post(
        "/api/v1/checkouts",
        json={
            "purchaseType": "class_booking",
            "purchaseReference": str(booking_id),
            "returnUrl": "https://app.example.test/bookings",
        },
        headers=headers(student, idempotency_key or key()),
    )


async def _provider_id(harness, checkout_id) -> str:
    async with harness.sessions() as session:
        payment = await session.get(Payment, UUID(checkout_id))
        return payment.provider_payment_id


def test_checkout_is_idempotent_and_single_per_booking(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness:
            alice = uuid4()
            booking = harness.studio.add_booking(alice)
            checkout_key = key()
            first = await _checkout(harness, alice, booking, checkout_key)
            assert first.status_code == 202
            assert first.json()["status"] == "pending"
            assert first.json()["amountMinor"] == 1500
            assert first.json()["providerRedirectUrl"].startswith("https://sandbox.example.test")
            replay = await _checkout(harness, alice, booking, checkout_key)
            assert replay.json()["id"] == first.json()["id"]
            second = await _checkout(harness, alice, booking)
            assert second.status_code == 409

    asyncio.run(scenario())


def test_checkout_rejects_foreign_or_free_bookings(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness:
            alice, bob = uuid4(), uuid4()
            booking = harness.studio.add_booking(alice)
            assert (await _checkout(harness, bob, booking)).status_code == 404
            free = harness.studio.add_booking(alice, price_minor=0)
            assert (await _checkout(harness, alice, free)).status_code == 409

    asyncio.run(scenario())


def test_verified_success_confirms_the_booking_once(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness:
            alice = uuid4()
            booking = harness.studio.add_booking(alice)
            checkout = (await _checkout(harness, alice, booking)).json()
            provider_id = await _provider_id(harness, checkout["id"])

            accepted = await harness.webhook("payment.succeeded", provider_id, "evt-1")
            assert accepted.status_code == 202
            replayed = await harness.webhook("payment.succeeded", provider_id, "evt-1")
            assert replayed.status_code == 409
            assert len(harness.studio.confirm_calls) == 1

            status = await harness.client.get(
                f"/api/v1/checkouts/{checkout['id']}", headers=headers(alice)
            )
            assert status.json()["status"] == "confirmed"
            assert status.json()["refundStatus"] is None

    asyncio.run(scenario())


def test_forged_or_stale_signatures_change_nothing(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness:
            alice = uuid4()
            checkout = (await _checkout(harness, alice, harness.studio.add_booking(alice))).json()
            provider_id = await _provider_id(harness, checkout["id"])
            forged = await harness.webhook("payment.succeeded", provider_id, signature="t=1,v1=00")
            assert forged.status_code == 401
            stale_body = b'{"id":"x","type":"payment.succeeded","data":{}}'
            stale = await harness.webhook(
                "payment.succeeded", provider_id, signature=harness.provider.sign(stale_body, 1)
            )
            assert stale.status_code == 401
            async with harness.sessions() as session:
                assert (await session.get(Payment, UUID(checkout["id"]))).status == "pending"
            assert harness.studio.confirm_calls == []

    asyncio.run(scenario())


def test_declined_payment_releases_the_reservation(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness:
            alice = uuid4()
            booking = harness.studio.add_booking(alice)
            checkout = (await _checkout(harness, alice, booking)).json()
            provider_id = await _provider_id(harness, checkout["id"])
            await harness.webhook("payment.failed", provider_id)
            assert [call["reason"] for call in harness.studio.expire_calls] == ["payment_failed"]
            status = await harness.client.get(
                f"/api/v1/checkouts/{checkout['id']}", headers=headers(alice)
            )
            assert status.json()["status"] == "failed"

    asyncio.run(scenario())


def test_late_success_refunds_once_and_never_confirms(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness:
            alice = uuid4()
            booking = harness.studio.add_booking(alice)
            checkout = (await _checkout(harness, alice, booking)).json()
            provider_id = await _provider_id(harness, checkout["id"])
            harness.studio.reject = True  # the reservation expired before payment arrived

            await harness.webhook("payment.succeeded", provider_id, "late-1")
            # A duplicate late callback with a new provider event ID.
            await harness.webhook("payment.succeeded", provider_id, "late-2")

            async with harness.sessions() as session:
                refunds = (await session.scalars(select(Refund))).all()
                payment = await session.get(Payment, UUID(checkout["id"]))
            assert len(refunds) == 1
            assert refunds[0].reason == "late_payment_after_reservation_expiry"
            assert refunds[0].idempotency_key == f"late-success:{checkout['id']}"
            assert refunds[0].amount_minor == 1500
            assert payment.settlement_status == "rejected"
            assert payment.status == "refunded"

            status = await harness.client.get(
                f"/api/v1/checkouts/{checkout['id']}", headers=headers(alice)
            )
            assert status.json()["refundReason"] == "late_payment_after_reservation_expiry"
            assert status.json()["refundStatus"] == "succeeded"

    asyncio.run(scenario())


def test_students_cannot_read_other_checkouts(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness:
            alice = uuid4()
            checkout = (await _checkout(harness, alice, harness.studio.add_booking(alice))).json()
            other = await harness.client.get(
                f"/api/v1/checkouts/{checkout['id']}", headers=headers(uuid4())
            )
            assert other.status_code == 404

    asyncio.run(scenario())


@pytest.mark.parametrize("reason", ["student_cancellation", "class_cancellation"])
def test_settlement_refunds_only_the_remainder_after_a_partial_refund(
    database_url: str, reason: str
) -> None:
    async def scenario() -> None:
        provider = SpyProvider()
        async with commerce_api(database_url, provider) as harness, async_fake_identity():
            allow_internal_studio_calls()
            _, booking, payment_id = await settled_payment(harness, 2000)
            partial = await harness.client.post(
                f"/api/v1/admin/payments/{payment_id}/refunds",
                json={"amountMinor": 500, "reason": "goodwill"},
                headers=owner(idempotency_key=key()),
            )
            assert partial.status_code == 202
            body = {
                "bookingId": str(booking),
                "reason": reason,
                "compensation": "refund_payment",
                "idempotencyKey": f"settle:{booking}",
            }
            for _ in range(2):  # Studio retries with the same key
                response = await harness.client.post(SETTLEMENT_PATH, json=body)
                assert response.status_code == 202, response.text
            refunds = await refunds_of(harness, payment_id)
            assert sorted(r.amount_minor for r in refunds) == [500, 1500]
            assert [c["amount"] for c in provider.refund_calls] == [500, 1500]
            async with harness.sessions() as session:
                assert (await session.get(Payment, payment_id)).status == "refunded"

    asyncio.run(scenario())


def test_settlement_after_full_partial_refunds_makes_no_provider_call(database_url: str) -> None:
    async def scenario() -> None:
        provider = SpyProvider()
        async with commerce_api(database_url, provider) as harness, async_fake_identity():
            allow_internal_studio_calls()
            _, booking, payment_id = await settled_payment(harness, 2000)
            for amount in (500, 1500):
                assert (
                    await harness.client.post(
                        f"/api/v1/admin/payments/{payment_id}/refunds",
                        json={"amountMinor": amount, "reason": "goodwill"},
                        headers=owner(idempotency_key=key()),
                    )
                ).status_code == 202
            calls = len(provider.refund_calls)
            response = await harness.client.post(
                SETTLEMENT_PATH,
                json={
                    "bookingId": str(booking),
                    "reason": "class_cancellation",
                    "compensation": "refund_payment",
                    "idempotencyKey": f"settle:{booking}",
                },
            )
            assert response.status_code == 202, response.text
            assert len(provider.refund_calls) == calls
            assert len(await refunds_of(harness, payment_id)) == 2

    asyncio.run(scenario())
