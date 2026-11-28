"""Voucher list performance on SQLite (feature 007, T065, FR-044).

Seeds 10,000 vouchers with stored codes, mixed statuses and dates, and asserts that the first
page, a ``q`` search, and a ``displayStatus`` filter each answer in under one second,
measured around the in-process request.
"""

import asyncio
import time
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import uuid4

import pytest
from fixtures.commerce_api import commerce_api, headers, migrated_url
from sqlalchemy import insert

from commerce.models import VoucherOffer
from commerce.voucher_crypto import encrypt_code

ROWS = 10_000
LIMIT_SECONDS = 1.0
OWNER = uuid4()


@pytest.fixture
def database_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url("sqlite", tmp_path, monkeypatch)


async def timed_get(client, params: dict | None = None) -> dict:
    started = time.perf_counter()
    response = await client.get(
        "/api/v1/vouchers", params=params, headers=headers(OWNER, roles="owner")
    )
    elapsed = time.perf_counter() - started
    assert response.status_code == 200, response.text
    assert elapsed < LIMIT_SECONDS, f"{params} took {elapsed:.2f}s"
    return response.json()


def voucher_row(index: int, now: datetime) -> dict:
    code = f"PROMO-{index:05d}" if index % 100 else f"SUMMER-{index:05d}"
    valid_from = now - timedelta(days=30)
    valid_until = None
    if index % 5 == 1:
        valid_from = now + timedelta(days=10)  # not yet valid
    elif index % 5 == 2:
        valid_from, valid_until = now - timedelta(days=30), now - timedelta(days=1)  # expired
    voucher_id = uuid4()
    return {
        "id": voucher_id,
        "code_digest": f"digest-{index:05d}",
        "code_ciphertext": encrypt_code(code, voucher_id),
        "discount_type": "percentage",
        "discount_value": 1000,
        "eligibility": "all",
        "valid_from": valid_from,
        "valid_until": valid_until,
        "redemption_limit": 10,
        "per_student_limit": 1,
        "status": "inactive" if index % 5 == 3 else "active",
        "failed_attempt_count": 0,
        "version": 1,
        "created_by": OWNER,
        "created_at": now - timedelta(seconds=ROWS - index),
        "updated_at": now,
    }


def test_voucher_list_first_page_search_and_filter(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness:
            now = datetime.now(UTC)
            async with harness.sessions() as session:
                await session.execute(
                    insert(VoucherOffer), [voucher_row(index, now) for index in range(ROWS)]
                )
                await session.commit()
            page = await timed_get(harness.client)
            assert len(page["items"]) == 50 and page["page"]["nextCursor"]
            found = await timed_get(harness.client, {"q": "summer-0"})
            assert found["items"]
            assert all("SUMMER-0" in item["code"] for item in found["items"])
            filtered = await timed_get(harness.client, {"displayStatus": "expired"})
            assert filtered["items"]
            assert {item["displayStatus"] for item in filtered["items"]} == {"expired"}

    asyncio.run(scenario())
