"""Feature 010 T185: re-publish archived offers, delete never-used offers and vouchers."""

import asyncio
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from fixtures.commerce_api import commerce_api, headers, migrated_url
from sqlalchemy import func, select

from commerce.domain.vouchers import code_digest
from commerce.models import PassOffer, Payment, StudentPass, VoucherOffer, VoucherRedemption
from commerce.observability import registry
from commerce.voucher_crypto import encrypt_code


def counter(action: str, outcome: str) -> float:
    labels = {"action": action, "outcome": outcome}
    return registry.get_sample_value("commerce_voucher_changes_total", labels) or 0.0


NOW = datetime.now(UTC)
OWNER = headers(uuid4(), roles="owner")


@pytest.fixture
def database_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url("sqlite", tmp_path, monkeypatch)


def run(database_url: str, scenario) -> None:
    async def main() -> None:
        async with commerce_api(database_url) as harness:
            await scenario(harness)

    asyncio.run(main())


async def make_offer(harness, status: str = "draft") -> UUID:
    async with harness.sessions() as session:
        offer = PassOffer(
            name="10 classes",
            description="",
            session_count=10,
            validity_days=90,
            price_minor=10000,
            currency="EUR",
            status=status,
            version=1,
            created_by=uuid4(),
        )
        session.add(offer)
        await session.commit()
        return offer.id


async def make_payment(harness, purchase_type: str, reference: UUID) -> UUID:
    async with harness.sessions() as session:
        payment = Payment(
            student_user_id=uuid4(),
            purchase_type=purchase_type,
            purchase_reference=reference,
            provider="sandbox",
            amount_minor=1000,
            discount_minor=0,
            currency="EUR",
            status="pending",
            idempotency_key=uuid4().hex,
            reference=f"PAY-{uuid4().hex[:12]}",
            vat_status="exempt",
            local_timezone="Europe/Paris",
            local_date=NOW.date(),
        )
        session.add(payment)
        await session.commit()
        return payment.id


async def make_voucher(harness) -> UUID:
    async with harness.sessions() as session:
        voucher_id = uuid4()
        voucher = VoucherOffer(
            id=voucher_id,
            code_digest=code_digest("SPRING15"),
            code_ciphertext=encrypt_code("SPRING15", voucher_id),
            discount_type="percentage",
            discount_value=1000,
            eligibility="all",
            valid_from=NOW - timedelta(days=1),
            redemption_limit=5,
            per_student_limit=1,
            status="active",
            version=1,
            created_by=uuid4(),
        )
        session.add(voucher)
        await session.commit()
        return voucher.id


async def count(harness, model) -> int:
    async with harness.sessions() as session:
        return await session.scalar(select(func.count()).select_from(model))


@pytest.mark.parametrize("state", ["draft", "published"])
def test_unused_offer_is_deleted(database_url: str, state: str) -> None:
    async def scenario(harness) -> None:
        offer_id = await make_offer(harness, state)
        response = await harness.client.delete(f"/api/v1/pass-offers/{offer_id}", headers=OWNER)
        assert response.status_code == 204, response.text
        assert await count(harness, PassOffer) == 0

    run(database_url, scenario)


def test_offer_with_a_pass_is_refused(database_url: str) -> None:
    async def scenario(harness) -> None:
        offer_id = await make_offer(harness, "published")
        async with harness.sessions() as session:
            session.add(
                StudentPass(
                    offer_id=offer_id,
                    student_user_id=uuid4(),
                    purchased_at=NOW,
                    valid_from=NOW,
                    expires_at=NOW + timedelta(days=30),
                    status="active",
                )
            )
            await session.commit()
        response = await harness.client.delete(f"/api/v1/pass-offers/{offer_id}", headers=OWNER)
        assert response.status_code == 409
        assert response.json()["code"] == "pass_offer_in_use"
        assert await count(harness, PassOffer) == 1

    run(database_url, scenario)


def test_offer_with_a_checkout_is_refused(database_url: str) -> None:
    async def scenario(harness) -> None:
        offer_id = await make_offer(harness, "archived")
        await make_payment(harness, "session_pass", offer_id)
        response = await harness.client.delete(f"/api/v1/pass-offers/{offer_id}", headers=OWNER)
        assert response.status_code == 409
        assert response.json()["code"] == "pass_offer_in_use"

    run(database_url, scenario)


def test_unknown_ids_are_not_found(database_url: str) -> None:
    async def scenario(harness) -> None:
        for path in ("pass-offers", "vouchers"):
            response = await harness.client.delete(f"/api/v1/{path}/{uuid4()}", headers=OWNER)
            assert response.status_code == 404

    run(database_url, scenario)


def test_archived_offer_can_be_republished(database_url: str) -> None:
    async def scenario(harness) -> None:
        offer_id = await make_offer(harness, "archived")
        response = await harness.client.patch(
            f"/api/v1/pass-offers/{offer_id}", json={"status": "published"}, headers=OWNER
        )
        assert response.status_code == 200, response.text
        assert response.json()["status"] == "published"

    run(database_url, scenario)


def test_unused_voucher_is_deleted(database_url: str) -> None:
    async def scenario(harness) -> None:
        voucher_id = await make_voucher(harness)
        before = counter("delete", "done")
        response = await harness.client.delete(f"/api/v1/vouchers/{voucher_id}", headers=OWNER)
        assert response.status_code == 204, response.text
        assert await count(harness, VoucherOffer) == 0
        assert counter("delete", "done") == before + 1

    run(database_url, scenario)


@pytest.mark.parametrize("state", ["reserved", "redeemed", "released"])
def test_redeemed_voucher_is_refused(database_url: str, state: str) -> None:
    async def scenario(harness) -> None:
        voucher_id = await make_voucher(harness)
        payment_id = await make_payment(harness, "session_pass", uuid4())
        async with harness.sessions() as session:
            session.add(
                VoucherRedemption(
                    voucher_offer_id=voucher_id,
                    student_user_id=uuid4(),
                    payment_id=payment_id,
                    discount_minor=100,
                    currency="EUR",
                    status=state,
                    redeemed_at=NOW,
                )
            )
            await session.commit()
        response = await harness.client.delete(f"/api/v1/vouchers/{voucher_id}", headers=OWNER)
        assert response.status_code == 409
        assert response.json()["code"] == "voucher_in_use"
        assert await count(harness, VoucherOffer) == 1

    run(database_url, scenario)


def test_inactive_voucher_is_listed_and_reactivated(database_url: str) -> None:
    async def scenario(harness) -> None:
        voucher_id = await make_voucher(harness)
        url = f"/api/v1/vouchers/{voucher_id}"
        off = await harness.client.patch(url, json={"status": "inactive"}, headers=OWNER)
        assert off.json()["displayStatus"] == "deactivated"
        listed = await harness.client.get("/api/v1/vouchers?status=inactive", headers=OWNER)
        assert [item["id"] for item in listed.json()["items"]] == [str(voucher_id)]
        on = await harness.client.patch(url, json={"status": "active"}, headers=OWNER)
        assert on.json()["displayStatus"] == "active"

    run(database_url, scenario)
