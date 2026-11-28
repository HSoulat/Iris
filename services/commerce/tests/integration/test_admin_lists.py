"""Admin list search, filters and 50-row cursor pages (feature 002, T110, FR-028).

Pass offers, vouchers and finance adjustments return ``{items, page: {nextCursor}}``.
"""

import asyncio
from collections.abc import Iterator
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from uuid import uuid4

import pytest
from fixtures.commerce_api import commerce_api, headers, migrated_url

from commerce.models import FinanceAdjustment, PassOffer, Payment, VoucherOffer
from commerce.voucher_crypto import encrypt_code


@pytest.fixture
def database_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url("sqlite", tmp_path, monkeypatch)


OWNER = uuid4()


def owner() -> dict[str, str]:
    return headers(OWNER, roles="owner")


async def walk(client, url: str, params: dict | None = None) -> list[dict]:
    """Follow ``page.nextCursor`` to the end and return every item."""
    items: list[dict] = []
    cursor = None
    while True:
        query = {**(params or {}), **({"cursor": cursor} if cursor else {})}
        response = await client.get(url, params=query, headers=owner())
        assert response.status_code == 200, response.text
        data = response.json()
        assert len(data["items"]) <= 50
        items += data["items"]
        cursor = data["page"]["nextCursor"]
        if not cursor:
            return items


def test_pass_offers_page_search_and_status(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness:
            base = datetime.now(UTC) - timedelta(days=1)
            async with harness.sessions() as session:
                for index in range(75):
                    session.add(
                        PassOffer(
                            name=f"Carnet {index:03d}" if index >= 5 else f"Decouverte {index}",
                            session_count=5,
                            validity_days=90,
                            price_minor=5000,
                            currency="EUR",
                            status="published" if index % 2 else "draft",
                            created_by=OWNER,
                            created_at=base + timedelta(minutes=index),
                        )
                    )
                await session.commit()
            url = "/api/v1/admin/pass-offers"
            first = (await harness.client.get(url, headers=owner())).json()
            assert len(first["items"]) == 50 and first["page"]["nextCursor"]
            assert first["items"][0]["name"] == "Carnet 074"
            assert len(await walk(harness.client, url)) == 75
            found = await walk(harness.client, url, {"q": "decou"})
            assert len(found) == 5
            drafts = await walk(harness.client, url, {"status": "draft"})
            assert drafts and {item["status"] for item in drafts} == {"draft"}
            assert (
                await harness.client.get(url, params={"cursor": "x"}, headers=owner())
            ).status_code == 400
            assert (
                await harness.client.get(url, params={"status": "bogus"}, headers=owner())
            ).status_code == 422
            professor = headers(uuid4(), roles="professor")
            assert (await harness.client.get(url, headers=professor)).status_code == 403

    asyncio.run(scenario())


def test_vouchers_page_and_status(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness:
            base = datetime.now(UTC) - timedelta(days=1)
            async with harness.sessions() as session:
                for index in range(55):
                    voucher_id = uuid4()
                    session.add(
                        VoucherOffer(
                            id=voucher_id,
                            code_digest=f"{index:064d}",
                            code_ciphertext=encrypt_code(f"CODE{index:04d}", voucher_id),
                            discount_type="percentage",
                            discount_value=10,
                            eligibility="all",
                            valid_from=base,
                            redemption_limit=5,
                            status="active" if index % 5 else "inactive",
                            version=1,
                            created_by=OWNER,
                            created_at=base + timedelta(minutes=index),
                        )
                    )
                await session.commit()
            url = "/api/v1/vouchers"
            assert len(await walk(harness.client, url)) == 55
            inactive = await walk(harness.client, url, {"status": "inactive"})
            assert len(inactive) == 11

    asyncio.run(scenario())


def test_adjustments_page_and_reference_search(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness:
            today = date.today()
            moment = datetime.now(UTC) - timedelta(hours=2)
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
                for index in range(70):
                    session.add(
                        FinanceAdjustment(
                            reference=f"ADJ-20261001-{index:06d}",
                            payment_id=payment.id,
                            amount_minor=-100,
                            reason="Rounding",
                            vat_status="exempt",
                            local_timezone="Europe/Paris",
                            local_date=today,
                            recorded_at=moment + timedelta(seconds=index),
                            recorded_by_user_id=OWNER,
                        )
                    )
                await session.commit()
            url = "/api/v1/admin/finance/adjustments"
            period = {"fromDate": today.isoformat(), "toDate": today.isoformat()}
            items = await walk(harness.client, url, period)
            assert len(items) == 70
            assert items[0]["reference"].endswith("000069")
            found = await walk(harness.client, url, {**period, "q": "adj-20261001-00006"})
            assert len(found) == 10

    asyncio.run(scenario())
