"""Manual finance adjustments (FR-067, research §20): owner-only, immutable, audit-first.

Runs on SQLite and, when COMMERCE_TEST_POSTGRES_URL is set, on PostgreSQL, where the trigger
must also refuse UPDATE and DELETE.
"""

import asyncio
from collections.abc import Iterator
from datetime import UTC, datetime
from pathlib import Path
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

import pytest
from fixtures.commerce_api import async_fake_identity, commerce_api, headers, key, migrated_url
from sqlalchemy import func, select, text
from sqlalchemy.exc import DBAPIError

from commerce.models import FinanceAdjustment, Payment

URL = "/api/v1/admin/finance/adjustments"
OWNER = uuid4()
ZONE = "Pacific/Auckland"


@pytest.fixture(params=["sqlite", "postgresql"])
def database_url(request, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url(request.param, tmp_path, monkeypatch)


def owner() -> dict[str, str]:
    return headers(OWNER, key(), roles="owner")


async def seed_payment(harness, *, vat_bp: int | None = 2000, zone: str = ZONE) -> Payment:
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
            confirmed_at=datetime.now(UTC),
            vat_status="registered" if vat_bp else "exempt",
            vat_rate_bp=vat_bp,
            local_timezone=zone,
            local_date=datetime.now(ZoneInfo(zone)).date(),
        )
        session.add(payment)
        await session.commit()
        return payment


async def stored(harness) -> int:
    async with harness.sessions() as session:
        return await session.scalar(select(func.count()).select_from(FinanceAdjustment))


def body(payment: Payment, amount: int = -300, reason: str = "Rounding correction") -> dict:
    return {"paymentId": str(payment.id), "amountMinor": amount, "reason": reason}


def test_owner_records_an_adjustment_copying_the_payment_snapshot(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness, async_fake_identity() as identity:
            payment = await seed_payment(harness)
            response = await harness.client.post(URL, json=body(payment), headers=owner())
            assert response.status_code == 201, response.text
            data = response.json()
            assert data["reference"].startswith(f"ADJ-{datetime.now(UTC):%Y%m%d}-")
            assert len(data["reference"]) == 19
            assert data["paymentReference"] == "PAY-20261001-AAAAAA"
            assert (data["amountMinor"], data["currency"]) == (-300, "EUR")
            assert data["reason"] == "Rounding correction"
            recorded = datetime.fromisoformat(data["recordedAt"])
            assert data["localDate"] == recorded.astimezone(ZoneInfo(ZONE)).date().isoformat()
            async with harness.sessions() as session:
                row = await session.scalar(select(FinanceAdjustment))
            assert (row.vat_status, row.vat_rate_bp, row.local_timezone) == (
                "registered",
                2000,
                ZONE,
            )
            assert row.recorded_by_user_id == OWNER
            assert [e["eventType"] for e in identity.events] == ["finance.adjustment_recorded"]
            metadata = identity.events[0]["metadata"]
            assert metadata["reference"] == data["reference"]
            assert metadata["payment_reference"] == "PAY-20261001-AAAAAA"
            assert metadata["amount_minor"] == -300

    asyncio.run(scenario())


def test_exempt_payment_gives_an_exempt_adjustment(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness, async_fake_identity():
            payment = await seed_payment(harness, vat_bp=None, zone="Europe/Paris")
            assert (
                await harness.client.post(URL, json=body(payment, 50), headers=owner())
            ).status_code == 201
            async with harness.sessions() as session:
                row = await session.scalar(select(FinanceAdjustment))
            assert (row.vat_status, row.vat_rate_bp) == ("exempt", None)

    asyncio.run(scenario())


def test_invalid_input_and_unknown_payment(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness, async_fake_identity() as identity:
            payment = await seed_payment(harness)
            for bad in (
                body(payment, 0),
                body(payment, reason=""),
                {"paymentId": str(payment.id), "amountMinor": 5},
                body(payment, reason="x" * 501),
                {**body(payment), "amountMinor": 1.5},
            ):
                response = await harness.client.post(URL, json=bad, headers=owner())
                assert response.status_code == 422, bad
            no_key = {k: v for k, v in owner().items() if k != "Idempotency-Key"}
            assert (
                await harness.client.post(URL, json=body(payment), headers=no_key)
            ).status_code == 422
            unknown = {**body(payment), "paymentId": str(uuid4())}
            assert (
                await harness.client.post(URL, json=unknown, headers=owner())
            ).status_code == 404
            assert await stored(harness) == 0
            assert identity.events == []

    asyncio.run(scenario())


def test_audit_failure_gives_503_and_stores_nothing(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness, async_fake_identity(fail=True):
            payment = await seed_payment(harness)
            response = await harness.client.post(URL, json=body(payment), headers=owner())
            assert response.status_code == 503
            assert await stored(harness) == 0

    asyncio.run(scenario())


def test_there_is_no_update_or_delete_route(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness, async_fake_identity():
            payment = await seed_payment(harness)
            created = (await harness.client.post(URL, json=body(payment), headers=owner())).json()
            async with harness.sessions() as session:
                row = await session.scalar(select(FinanceAdjustment))
            for path in (URL, f"{URL}/{row.id}", f"{URL}/{created['reference']}"):
                for method in ("PUT", "PATCH", "DELETE"):
                    response = await harness.client.request(
                        method, path, json={"reason": "x"}, headers=owner()
                    )
                    assert response.status_code in (404, 405), (method, path)
            for method in ("PUT", "PATCH", "DELETE"):
                response = await harness.client.request(method, URL, headers=owner())
                assert response.status_code == 405
            assert await stored(harness) == 1

    asyncio.run(scenario())


def test_list_is_filtered_by_local_date_and_newest_first(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness, async_fake_identity():
            payment = await seed_payment(harness)
            references = []
            for amount in (-100, 250, -50):
                response = await harness.client.post(
                    URL, json=body(payment, amount), headers=owner()
                )
                references.append(response.json()["reference"])
            today = response.json()["localDate"]
            listed = await harness.client.get(
                URL, params={"fromDate": today, "toDate": today}, headers=owner()
            )
            assert listed.status_code == 200
            items = listed.json()["items"]
            assert [i["amountMinor"] for i in items] == [-50, 250, -100]
            assert {i["reference"] for i in items} == set(references)
            earlier = await harness.client.get(
                URL, params={"fromDate": "2020-01-01", "toDate": "2020-01-31"}, headers=owner()
            )
            assert earlier.json()["items"] == []

    asyncio.run(scenario())


def test_list_range_validation(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness:
            for start, end in (("2026-10-02", "2026-10-01"), ("2026-01-01", "2027-01-02")):
                response = await harness.client.get(
                    URL, params={"fromDate": start, "toDate": end}, headers=owner()
                )
                assert response.status_code == 422, (start, end)
            ok = await harness.client.get(
                URL, params={"fromDate": "2026-01-01", "toDate": "2026-12-31"}, headers=owner()
            )
            assert ok.status_code == 200  # 365 days (<= 366)

    asyncio.run(scenario())


def test_postgres_trigger_rejects_update_and_delete(database_url: str) -> None:
    if not database_url.startswith("postgresql"):
        pytest.skip("immutability trigger exists on PostgreSQL only")

    async def scenario() -> None:
        async with commerce_api(database_url) as harness, async_fake_identity():
            payment = await seed_payment(harness)
            await harness.client.post(URL, json=body(payment), headers=owner())
            async with harness.sessions() as session:
                row_id: UUID = (await session.scalar(select(FinanceAdjustment))).id
            for statement in (
                "UPDATE commerce_finance_adjustments SET amount_minor = -1 WHERE id = :id",
                "DELETE FROM commerce_finance_adjustments WHERE id = :id",
            ):
                with pytest.raises(DBAPIError, match="immutable"):
                    async with harness.sessions() as session:
                        await session.execute(text(statement), {"id": row_id})
                        await session.commit()

    asyncio.run(scenario())
