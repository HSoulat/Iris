"""Free orders (feature 010 T120): a final amount of 0 completes without a payment provider."""

import asyncio
from collections.abc import Iterator
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from fixtures.commerce_api import (
    WEBHOOK_SECRET,
    commerce_api,
    headers,
    key,
    migrated_url,
)
from sqlalchemy import func, select

from commerce.domain.finance import report_lines
from commerce.domain.pass_ledger import balance
from commerce.models import Payment, Refund, StudentPass, VoucherRedemption
from commerce.providers.payment_provider import SandboxPaymentProvider


@pytest.fixture
def database_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url("sqlite", tmp_path, monkeypatch)


class RealPay(SandboxPaymentProvider):
    """A non-sandbox provider that must never be called for a free order."""

    name = "realpay"

    async def create_checkout(self, **kwargs):  # pragma: no cover - must not run
        raise AssertionError("a free order reached a payment provider")


def _offer(price: int) -> dict:
    return {
        "name": "Carte",
        "sessionCount": 5,
        "validityDays": 90,
        "priceMinor": price,
        "currency": "EUR",
        "status": "published",
    }


async def _offer_id(harness, price: int) -> str:
    created = await harness.client.post(
        "/api/v1/pass-offers", json=_offer(price), headers=headers(uuid4(), roles="owner")
    )
    assert created.status_code == 201, created.text
    return created.json()["id"]


async def _voucher(harness, code: str, **extra) -> None:
    body = {
        "code": code,
        "discountType": "percentage",
        "discountValue": 10000,
        "validFrom": (datetime.now(UTC) - timedelta(days=1)).isoformat(),
        "redemptionLimit": 5,
        **extra,
    }
    created = await harness.client.post(
        "/api/v1/vouchers", json=body, headers=headers(uuid4(), roles="owner")
    )
    assert created.status_code == 201, created.text


async def _checkout(harness, student, kind, reference, idem=None, voucher=None, extra=None):
    body = {
        "purchaseType": kind,
        "purchaseReference": str(reference),
        "returnUrl": "https://app.example.test/x",
    }
    if voucher:
        body["voucherCode"] = voucher
    return await harness.client.post(
        "/api/v1/checkouts", json=body, headers={**headers(student, idem or key()), **(extra or {})}
    )


def _assert_complete(response, amount: int = 0) -> dict:
    assert response.status_code == 202, response.text
    body = response.json()
    assert body["status"] == "confirmed"
    assert body["amountMinor"] == amount
    assert body["providerRedirectUrl"] is None
    return body


def test_zero_euro_pass_is_issued_at_once_and_idempotent(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness:
            alice = uuid4()
            offer = await _offer_id(harness, 0)
            idem = key()
            first = _assert_complete(await _checkout(harness, alice, "session_pass", offer, idem))
            replay = await _checkout(harness, alice, "session_pass", offer, idem)
            assert replay.json()["id"] == first["id"]
            async with harness.sessions() as session:
                payment = await session.get(Payment, UUID(first["id"]))
                assert payment.provider == "free"
                assert payment.status == "confirmed"
                assert payment.confirmed_at is not None and payment.local_date is not None
                passes = list(await session.scalars(select(StudentPass)))
                assert len(passes) == 1
                assert await balance(session, passes[0].id) == 5
                lines = await report_lines(session, date(2000, 1, 1), date(2100, 1, 1))
                assert [(line.gross_minor, line.net_minor) for line in lines] == [(0, 0)]
            assert harness.studio.confirm_calls == []

    asyncio.run(scenario())


def test_full_voucher_on_a_paid_pass_issues_it_and_redeems(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness:
            alice = uuid4()
            offer = await _offer_id(harness, 12000)
            await _voucher(harness, "FREE100")
            quote = await harness.client.post(
                "/api/v1/vouchers/validate",
                json={
                    "code": "FREE100",
                    "purchaseType": "session_pass",
                    "purchaseReference": offer,
                },
                headers=headers(alice),
            )
            assert quote.json()["accepted"] is True
            assert quote.json()["totalAmountMinor"] == 0
            assert quote.json()["discountAmountMinor"] == 12000
            body = _assert_complete(
                await _checkout(harness, alice, "session_pass", offer, voucher="FREE100")
            )
            async with harness.sessions() as session:
                payment = await session.get(Payment, UUID(body["id"]))
                assert (payment.provider, payment.discount_minor) == ("free", 12000)
                redemption = await session.scalar(select(VoucherRedemption))
                assert redemption.status == "redeemed"
                assert await session.scalar(select(func.count()).select_from(StudentPass)) == 1
                lines = await report_lines(session, date(2000, 1, 1), date(2100, 1, 1))
                assert [
                    (line.gross_minor, line.discount_minor, line.net_minor) for line in lines
                ] == [(12000, 12000, 0)]
                assert lines[0].voucher_redeemed is True

    asyncio.run(scenario())


def test_full_voucher_on_a_class_booking_confirms_with_studio(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness:
            alice = uuid4()
            booking = harness.studio.add_booking(alice, price_minor=1500)
            await _voucher(harness, "FREE100", eligibility="class_booking")
            idem = key()
            body = _assert_complete(
                await _checkout(harness, alice, "class_booking", booking, idem, "FREE100")
            )
            replay = await _checkout(harness, alice, "class_booking", booking, idem, "FREE100")
            assert replay.json()["id"] == body["id"]
            assert len(harness.studio.confirm_calls) == 1
            assert harness.studio.confirm_calls[0]["key"] == f"payment:{body['id']}"
            async with harness.sessions() as session:
                payment = await session.get(Payment, UUID(body["id"]))
                assert payment.settlement_status == "confirmed"
                assert payment.provider == "free"
                assert await session.scalar(select(func.count()).select_from(Refund)) == 0

    asyncio.run(scenario())


def test_free_order_needs_neither_a_sandbox_nor_a_configured_provider(database_url: str) -> None:
    async def scenario() -> None:
        provider = RealPay(WEBHOOK_SECRET, "https://realpay.example.test")
        async with commerce_api(database_url, provider=provider) as harness:
            tester = uuid4()
            offer = await _offer_id(harness, 0)
            _assert_complete(await _checkout(harness, tester, "session_pass", offer))
            async with harness.sessions() as session:
                assert await session.scalar(select(func.count()).select_from(Payment)) == 1

    asyncio.run(scenario())


def test_free_order_ignores_a_missing_provider_but_paid_still_503(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness:
            from commerce.main import app

            app.state.payment_provider = None
            alice = uuid4()
            free = await _offer_id(harness, 0)
            _assert_complete(await _checkout(harness, alice, "session_pass", free))
            paid = await _offer_id(harness, 900)
            response = await _checkout(harness, alice, "session_pass", paid)
            assert response.status_code == 503
            async with harness.sessions() as session:
                assert await session.scalar(select(func.count()).select_from(Payment)) == 1

    asyncio.run(scenario())
