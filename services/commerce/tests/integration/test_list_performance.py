"""Admin list performance on PostgreSQL (feature 002, T111, FR-028, research §28).

Seeds 10,000 offers and adjustments and asserts that the first page (50 rows) and one
filtered search each answer in under one second, measured around the in-process request.
Runs only with ``COMMERCE_TEST_POSTGRES_URL``; select with ``-m list_performance``.
"""

import asyncio
import time
from collections.abc import Iterator
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from uuid import uuid4

import pytest
from fixtures.commerce_api import commerce_api, headers, migrated_url
from sqlalchemy import insert

from commerce.models import FinanceAdjustment, PassOffer, Payment

pytestmark = pytest.mark.list_performance

ROWS = 10_000
LIMIT_SECONDS = 1.0
OWNER = uuid4()


@pytest.fixture
def database_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url("postgresql", tmp_path, monkeypatch)


async def timed_get(client, url: str, params: dict | None = None) -> dict:
    started = time.perf_counter()
    response = await client.get(url, params=params, headers=headers(OWNER, roles="owner"))
    elapsed = time.perf_counter() - started
    assert response.status_code == 200, response.text
    assert elapsed < LIMIT_SECONDS, f"{url} {params} took {elapsed:.2f}s"
    return response.json()


def test_offer_list_first_page_and_search(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness:
            base = datetime.now(UTC) - timedelta(days=30)
            async with harness.sessions() as session:
                await session.execute(
                    insert(PassOffer),
                    [
                        {
                            "id": uuid4(),
                            "name": f"Carnet {index:05d}" if index % 100 else f"Retreat {index}",
                            "description": "",
                            "session_count": 5,
                            "validity_days": 90,
                            "price_minor": 5000,
                            "currency": "EUR",
                            "eligibility": "all_students",
                            "status": "published" if index % 2 else "draft",
                            "version": 1,
                            "created_by": OWNER,
                            "created_at": base + timedelta(seconds=index),
                        }
                        for index in range(ROWS)
                    ],
                )
                await session.commit()
            url = "/api/v1/admin/pass-offers"
            page = await timed_get(harness.client, url)
            assert len(page["items"]) == 50 and page["page"]["nextCursor"]
            found = await timed_get(harness.client, url, {"q": "retreat", "status": "draft"})
            assert found["items"]

    asyncio.run(scenario())


def test_adjustment_list_first_page_and_search(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness:
            today = date.today()
            moment = datetime.now(UTC) - timedelta(hours=5)
            async with harness.sessions() as session:
                payment = Payment(
                    student_user_id=uuid4(),
                    purchase_type="session_pass",
                    purchase_reference=uuid4(),
                    provider="sandbox",
                    amount_minor=2400,
                    discount_minor=0,
                    currency="EUR",
                    status="confirmed",
                    idempotency_key=uuid4().hex,
                    reference="PAY-20261001-AAAAAA",
                    confirmed_at=moment,
                    vat_status="exempt",
                    local_timezone="Europe/Paris",
                    local_date=today,
                )
                session.add(payment)
                await session.flush()
                await session.execute(
                    insert(FinanceAdjustment),
                    [
                        {
                            "id": uuid4(),
                            "reference": f"ADJ-20261001-{index:06d}",
                            "payment_id": payment.id,
                            "amount_minor": -100,
                            "reason": "Rounding",
                            "vat_status": "exempt",
                            "local_timezone": "Europe/Paris",
                            "local_date": today,
                            "recorded_at": moment + timedelta(seconds=index),
                            "recorded_by_user_id": OWNER,
                        }
                        for index in range(ROWS)
                    ],
                )
                await session.commit()
            url = "/api/v1/admin/finance/adjustments"
            period = {"fromDate": today.isoformat(), "toDate": today.isoformat()}
            page = await timed_get(harness.client, url, period)
            assert len(page["items"]) == 50 and page["page"]["nextCursor"]
            found = await timed_get(harness.client, url, {**period, "q": "adj-20261001-0099"})
            assert len(found["items"]) == 50

    asyncio.run(scenario())
