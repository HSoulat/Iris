"""Owner VAT setting, payment and refund snapshots, and transaction dates (FR-053, FR-068)."""

import asyncio
import re
from collections.abc import Iterator
from datetime import UTC
from pathlib import Path
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

import pytest
from fixtures.commerce_api import (
    async_fake_identity,
    commerce_api,
    fake_identity,
    headers,
    key,
    migrated_url,
)
from sqlalchemy import func, select

from commerce.domain.payment_events import request_refund
from commerce.models import Payment, Refund, VatSetting


@pytest.fixture(params=["sqlite", "postgresql"])
def database_url(request, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url(request.param, tmp_path, monkeypatch)


def _owner(owner: UUID) -> dict[str, str]:
    return headers(owner, roles="owner")


async def _checkout(harness, student: UUID) -> str:
    booking = harness.studio.add_booking(student)
    response = await harness.client.post(
        "/api/v1/checkouts",
        json={
            "purchaseType": "class_booking",
            "purchaseReference": str(booking),
            "returnUrl": "https://app.example.test/bookings",
        },
        headers=headers(student, key()),
    )
    assert response.status_code == 202, response.text
    return response.json()["id"]


async def _put(harness, owner: UUID, body: dict):
    return await harness.client.put("/api/v1/admin/vat-setting", json=body, headers=_owner(owner))


def test_get_returns_the_seeded_exempt_setting(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness:
            response = await harness.client.get(
                "/api/v1/admin/vat-setting", headers=_owner(uuid4())
            )
            assert response.status_code == 200
            body = response.json()
            assert body["current"]["status"] == "exempt"
            assert body["current"]["rateBp"] is None
            assert len(body["history"]) == 1

    asyncio.run(scenario())


def test_invalid_settings_are_rejected_with_a_field(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness, async_fake_identity() as identity:
            owner = uuid4()
            cases = (
                ({"status": "registered"}, "vat-rate-required"),
                ({"status": "registered", "rateBp": 0}, "vat-rate-invalid"),
                ({"status": "registered", "rateBp": 10001}, "vat-rate-invalid"),
                ({"status": "exempt", "rateBp": 2000}, "vat-rate-not-allowed"),
                ({"status": "other"}, "about:blank"),
            )
            for body, code in cases:
                response = await _put(harness, owner, body)
                assert response.status_code == 422, body
                assert response.json()["type"] == code, body
            assert identity.events == []
            async with harness.sessions() as session:
                assert await session.scalar(select(func.count()).select_from(VatSetting)) == 1

    asyncio.run(scenario())


def test_change_appends_history_audits_and_snapshots_only_new_payments(
    database_url: str,
) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness, async_fake_identity() as identity:
            owner, alice = uuid4(), uuid4()
            before = await _checkout(harness, alice)

            saved = await _put(harness, owner, {"status": "registered", "rateBp": 2000})
            assert saved.status_code == 200, saved.text
            assert saved.json()["status"] == "registered"
            assert saved.json()["rateBp"] == 2000
            after = await _checkout(harness, uuid4())

            state = (
                await harness.client.get("/api/v1/admin/vat-setting", headers=_owner(owner))
            ).json()
            assert state["current"]["rateBp"] == 2000
            assert [item["status"] for item in state["history"]] == ["registered", "exempt"]

            assert [event["eventType"] for event in identity.events] == ["settings.vat_changed"]
            event = identity.events[0]
            assert event["actorId"] == str(owner)
            assert event["metadata"]["status"] == "registered"
            assert event["metadata"]["rate_bp"] == 2000

            async with harness.sessions() as session:
                first = await session.get(Payment, UUID(before))
                second = await session.get(Payment, UUID(after))
                assert (first.vat_status, first.vat_rate_bp) == ("exempt", None)
                assert (second.vat_status, second.vat_rate_bp) == ("registered", 2000)

    asyncio.run(scenario())


def test_refund_copies_its_payment_vat_not_the_current_setting(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness, async_fake_identity():
            owner, alice = uuid4(), uuid4()
            await _put(harness, owner, {"status": "registered", "rateBp": 2000})
            checkout = await _checkout(harness, alice)
            await _put(harness, owner, {"status": "registered", "rateBp": 550})
            await _put(harness, owner, {"status": "exempt"})

            async with harness.sessions() as session:
                payment = await session.get(Payment, UUID(checkout))
                payment.status = "confirmed"
                refund = await request_refund(
                    session,
                    payment,
                    reason="student_cancellation",
                    idempotency_key=f"vat-test:{payment.id}",
                    amount_minor=500,
                )
                await session.commit()
                assert (refund.vat_status, refund.vat_rate_bp) == ("registered", 2000)

    asyncio.run(scenario())


def test_audit_failure_fails_closed_and_changes_nothing(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness:
            with fake_identity(fail=True):
                response = await _put(harness, uuid4(), {"status": "registered", "rateBp": 2000})
            assert response.status_code == 503
            async with harness.sessions() as session:
                assert await session.scalar(select(func.count()).select_from(VatSetting)) == 1

    asyncio.run(scenario())


def test_payment_gets_reference_timezone_and_confirmation_date(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness:
            harness.studio.timezone = "Pacific/Auckland"
            alice = uuid4()
            checkout = await _checkout(harness, alice)
            async with harness.sessions() as session:
                payment = await session.get(Payment, UUID(checkout))
                provider_id = payment.provider_payment_id
                assert re.fullmatch(r"PAY-\d{8}-[0-9A-F]{6}", payment.reference)
                assert payment.local_timezone == "Pacific/Auckland"
                assert payment.confirmed_at is None
                assert payment.local_date is None

            # The studio zone changes afterwards; the payment keeps the one it was created with.
            harness.studio.timezone = "America/Montreal"
            await harness.webhook("payment.succeeded", provider_id)
            async with harness.sessions() as session:
                payment = await session.get(Payment, UUID(checkout))
                assert payment.status == "confirmed"
                assert payment.confirmed_at is not None
                confirmed = payment.confirmed_at.replace(tzinfo=UTC)
                assert (
                    payment.local_date == confirmed.astimezone(ZoneInfo("Pacific/Auckland")).date()
                )
                assert payment.local_timezone == "Pacific/Auckland"

    asyncio.run(scenario())


def test_refund_gets_its_dates_when_it_succeeds(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness, async_fake_identity():
            owner, alice = uuid4(), uuid4()
            await _put(harness, owner, {"status": "registered", "rateBp": 1000})
            harness.studio.timezone = "Asia/Tokyo"
            checkout = await _checkout(harness, alice)
            async with harness.sessions() as session:
                provider_id = (await session.get(Payment, UUID(checkout))).provider_payment_id
            harness.studio.reject = True  # late success: the payment is refunded in full
            await harness.webhook("payment.succeeded", provider_id)

            async with harness.sessions() as session:
                refund = await session.scalar(select(Refund))
                assert refund is not None
                assert refund.status == "succeeded"
                assert refund.local_timezone == "Asia/Tokyo"
                assert (refund.vat_status, refund.vat_rate_bp) == ("registered", 1000)
                assert refund.completed_at is not None
                completed = refund.completed_at.replace(tzinfo=UTC)
                assert refund.local_date == completed.astimezone(ZoneInfo("Asia/Tokyo")).date()

    asyncio.run(scenario())
