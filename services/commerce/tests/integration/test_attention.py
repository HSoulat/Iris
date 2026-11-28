"""Commerce attention items (FR-025, US4 AS3): refund_failed is owner-only."""

import asyncio
from collections.abc import Iterator
from pathlib import Path
from uuid import uuid4

import pytest
from fixtures.commerce_api import commerce_api, headers, migrated_url

from commerce.models import Payment, Refund

PATH = "/api/v1/admin/attention/commerce"


@pytest.fixture
def database_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url("sqlite", tmp_path, monkeypatch)


async def _seed_refunds(sessions, statuses: list[str]) -> None:
    async with sessions() as session:
        payment = Payment(
            student_user_id=uuid4(),
            purchase_type="class_booking",
            purchase_reference=uuid4(),
            provider="sandbox",
            amount_minor=1500,
            currency="EUR",
            status="confirmed",
            idempotency_key=uuid4().hex,
        )
        session.add(payment)
        await session.flush()
        for status in statuses:
            session.add(
                Refund(
                    payment_id=payment.id,
                    amount_minor=100,
                    reason="student_cancellation",
                    status=status,
                    idempotency_key=uuid4().hex,
                )
            )
        await session.commit()


def test_empty_when_no_refund_failed(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness:
            await _seed_refunds(harness.sessions, ["pending", "succeeded"])
            response = await harness.client.get(PATH, headers=headers(uuid4(), roles="owner"))
            assert response.status_code == 200
            assert response.json() == {"items": []}

    asyncio.run(scenario())


def test_owner_sees_failed_refund_count(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness:
            await _seed_refunds(harness.sessions, ["failed", "failed", "pending", "succeeded"])
            response = await harness.client.get(PATH, headers=headers(uuid4(), roles="owner"))
            assert response.status_code == 200
            assert response.json() == {
                "items": [
                    {
                        "kind": "refund_failed",
                        "count": 2,
                        "severity": "critical",
                        "label": "Refunds failed",
                        "target": "/admin/bookings",
                    }
                ]
            }

    asyncio.run(scenario())
