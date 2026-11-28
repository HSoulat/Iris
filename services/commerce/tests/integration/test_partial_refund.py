"""Owner partial refunds: cap, idempotency, VAT snapshot, audit-first, event (FR-066)."""

import asyncio
from collections.abc import Iterator
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from fixtures.commerce_api import async_fake_identity, commerce_api, key, migrated_url
from fixtures.support_actions import SpyProvider, owner, refunds_of, settled_payment
from sqlalchemy import select

from commerce.events.outbox import OutboxEvent
from commerce.models import Payment
from commerce.observability import registry


def _actions(outcome: str) -> float:
    labels = {"kind": "partial_refund", "outcome": outcome}
    return registry.get_sample_value("iris_commerce_support_actions_total", labels) or 0.0


@pytest.fixture(params=["sqlite", "postgresql"])
def database_url(request, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url(request.param, tmp_path, monkeypatch)


def _url(payment_id) -> str:
    return f"/api/v1/admin/payments/{payment_id}/refunds"


async def _partial(harness, payment_id, amount: int, idempotency_key: str | None = None, **kw):
    return await harness.client.post(
        _url(payment_id),
        json={"amountMinor": amount, "reason": kw.pop("reason", "Goodwill gesture")},
        headers=owner(idempotency_key=idempotency_key or key()),
    )


def test_two_partial_refunds_leave_the_remainder(database_url: str) -> None:
    async def scenario() -> None:
        provider = SpyProvider()
        async with commerce_api(database_url, provider) as harness, async_fake_identity() as ident:
            _, booking, payment_id = await settled_payment(harness, 2000)
            async with harness.sessions() as session:
                payment = await session.get(Payment, payment_id)
                payment.vat_status, payment.vat_rate_bp = "registered", 2000
                await session.commit()

            assert (
                await _partial(harness, payment_id, 500, reason="Late start")
            ).status_code == 202
            assert (await _partial(harness, payment_id, 300)).status_code == 202

            refunds = await refunds_of(harness, payment_id)
            assert [r.amount_minor for r in refunds] == [500, 300]
            assert all(r.reason == "owner_partial" and r.status == "succeeded" for r in refunds)
            assert refunds[0].note == "Late start"
            assert (refunds[0].vat_status, refunds[0].vat_rate_bp) == ("registered", 2000)
            assert refunds[0].local_timezone == harness.studio.timezone
            assert refunds[0].policy_override is False
            assert [c["amount"] for c in provider.refund_calls] == [500, 300]

            too_much = await _partial(harness, payment_id, 1500)
            assert too_much.status_code == 422
            assert too_much.headers["content-type"].startswith("application/problem+json")
            assert too_much.json()["remainingMinor"] == 1200
            assert len(await refunds_of(harness, payment_id)) == 2

            async with harness.sessions() as session:
                payment = await session.get(Payment, payment_id)
                assert payment.status == "partially_refunded"
            # Booking untouched: no studio call beyond the original confirmation.
            assert len(harness.studio.confirm_calls) == 1
            assert harness.studio.expire_calls == []
            assert booking in harness.studio.bookings
            assert [e["eventType"] for e in ident.events] == ["support.partial_refund"] * 2
            assert ident.events[0]["metadata"]["amount_minor"] == 500
            assert ident.events[0]["metadata"]["payment_id"] == str(payment_id)

    asyncio.run(scenario())


def test_fully_refunded_payment_gets_409(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness, async_fake_identity():
            _, _, payment_id = await settled_payment(harness, 2000)
            done, rejected = _actions("done"), _actions("rejected")
            assert (await _partial(harness, payment_id, 2000)).status_code == 202
            response = await _partial(harness, payment_id, 1)
            assert response.status_code == 409
            assert (_actions("done") - done, _actions("rejected") - rejected) == (1, 1)
            assert response.json()["remainingMinor"] == 0
            assert len(await refunds_of(harness, payment_id)) == 1

    asyncio.run(scenario())


def test_same_idempotency_key_creates_one_refund(database_url: str) -> None:
    async def scenario() -> None:
        provider = SpyProvider()
        async with commerce_api(database_url, provider) as harness, async_fake_identity() as ident:
            _, _, payment_id = await settled_payment(harness, 2000)
            same = key()
            for _ in range(2):
                assert (await _partial(harness, payment_id, 500, same)).status_code == 202
            assert len(await refunds_of(harness, payment_id)) == 1
            assert len(provider.refund_calls) == 1
            assert len(ident.events) == 1

    asyncio.run(scenario())


def test_only_confirmed_payments_qualify_and_unknown_is_404(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness, async_fake_identity() as ident:
            assert (await _partial(harness, uuid4(), 100)).status_code == 404
            student = uuid4()
            booking = harness.studio.add_booking(student, price_minor=2000)
            checkout = await harness.client.post(
                "/api/v1/checkouts",
                json={
                    "purchaseType": "class_booking",
                    "purchaseReference": str(booking),
                    "returnUrl": "https://app.example.test/bookings",
                },
                headers={
                    "X-Test-User": str(student),
                    "X-Test-Roles": "student",
                    "Idempotency-Key": key(),
                },
            )
            pending = await _partial(harness, UUID(checkout.json()["id"]), 100)
            assert pending.status_code == 409
            assert ident.events == []

    asyncio.run(scenario())


def test_invalid_amounts_and_reasons_are_rejected(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness, async_fake_identity() as ident:
            _, _, payment_id = await settled_payment(harness, 2000)
            for body in (
                {"amountMinor": 0, "reason": "x"},
                {"amountMinor": -5, "reason": "x"},
                {"amountMinor": 100},
                {"amountMinor": 100, "reason": ""},
                {"amountMinor": 100, "reason": "x" * 501},
            ):
                response = await harness.client.post(
                    _url(payment_id), json=body, headers=owner(idempotency_key=key())
                )
                assert response.status_code == 422, body
            missing = await harness.client.post(
                _url(payment_id), json={"amountMinor": 100, "reason": "x"}, headers=owner()
            )
            assert missing.status_code == 422
            assert ident.events == []
            assert await refunds_of(harness, payment_id) == []

    asyncio.run(scenario())


def test_audit_failure_gives_503_and_no_refund(database_url: str) -> None:
    async def scenario() -> None:
        provider = SpyProvider()
        async with commerce_api(database_url, provider) as harness:
            _, _, payment_id = await settled_payment(harness, 2000)
            unavailable = _actions("audit_unavailable")
            async with async_fake_identity(fail=True):
                response = await _partial(harness, payment_id, 500)
            assert response.status_code == 503
            assert _actions("audit_unavailable") - unavailable == 1
            assert await refunds_of(harness, payment_id) == []
            assert provider.refund_calls == []

    asyncio.run(scenario())


def test_refund_event_carries_amount_currency_and_reason(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness, async_fake_identity():
            student, _, payment_id = await settled_payment(harness, 2000)
            assert (await _partial(harness, payment_id, 500)).status_code == 202
            async with harness.sessions() as session:
                events = list(
                    await session.scalars(
                        select(OutboxEvent)
                        .where(OutboxEvent.event_type == "commerce.refund.status.changed")
                        .order_by(OutboxEvent.created_at, OutboxEvent.aggregate_version)
                    )
                )
            assert events
            for event in events:
                assert event.data == {
                    "studentId": str(student),
                    "paymentId": str(payment_id),
                    "amountMinor": 500,
                    "currency": "EUR",
                    "reason": "owner_partial",
                }

    asyncio.run(scenario())
