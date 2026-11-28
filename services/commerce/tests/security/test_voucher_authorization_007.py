"""Voucher management is owner-only; professors keep a read-only list (FR-041, SC-007)."""

import asyncio
from collections.abc import Iterator
from pathlib import Path
from uuid import uuid4

import pytest
from fixtures.commerce_api import commerce_api, headers, migrated_url
from sqlalchemy import select

from commerce.domain.vouchers import voucher_code
from commerce.models import VoucherOffer

VOUCHERS = "/api/v1/vouchers"
NEW_VOUCHER = {
    "code": "SPRING15",
    "discountType": "percentage",
    "discountValue": 1500,
    "validFrom": "2026-01-01T00:00:00Z",
    "redemptionLimit": 10,
}


@pytest.fixture
def database_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url("sqlite", tmp_path, monkeypatch)


async def _rows(harness) -> list[tuple[str | None, str]]:
    async with harness.sessions() as session:
        offers = (await session.scalars(select(VoucherOffer))).all()
        return sorted((voucher_code(offer), offer.status) for offer in offers)


def test_signed_out_callers_are_unauthenticated(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness:
            voucher_id = uuid4()
            assert (await harness.client.get(VOUCHERS)).status_code == 401
            assert (await harness.client.post(VOUCHERS, json=NEW_VOUCHER)).status_code == 401
            patched = await harness.client.patch(
                f"{VOUCHERS}/{voucher_id}", json={"status": "inactive"}
            )
            assert patched.status_code == 401
            assert await _rows(harness) == []

    asyncio.run(scenario())


def test_students_are_denied_every_voucher_operation(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness:
            created = await harness.client.post(
                VOUCHERS, json=NEW_VOUCHER, headers=headers(uuid4(), roles="owner")
            )
            assert created.status_code == 201
            voucher_id = created.json()["id"]
            who = headers(uuid4(), roles="student")
            assert (await harness.client.get(VOUCHERS, headers=who)).status_code == 403
            denied = await harness.client.post(
                VOUCHERS, json={**NEW_VOUCHER, "code": "OTHER99"}, headers=who
            )
            assert denied.status_code == 403
            patched = await harness.client.patch(
                f"{VOUCHERS}/{voucher_id}", json={"status": "inactive"}, headers=who
            )
            assert patched.status_code == 403
            assert await _rows(harness) == [("SPRING15", "active")]

    asyncio.run(scenario())


def test_professors_read_the_list_but_cannot_create_or_deactivate(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness:
            created = await harness.client.post(
                VOUCHERS, json=NEW_VOUCHER, headers=headers(uuid4(), roles="owner")
            )
            assert created.status_code == 201
            voucher_id = created.json()["id"]
            who = headers(uuid4(), roles="professor")

            listed = await harness.client.get(VOUCHERS, headers=who)
            assert listed.status_code == 200
            assert [item["code"] for item in listed.json()["items"]] == ["SPRING15"]

            denied = await harness.client.post(
                VOUCHERS, json={**NEW_VOUCHER, "code": "OTHER99"}, headers=who
            )
            assert denied.status_code == 403
            patched = await harness.client.patch(
                f"{VOUCHERS}/{voucher_id}", json={"status": "inactive"}, headers=who
            )
            assert patched.status_code == 403
            assert await _rows(harness) == [("SPRING15", "active")]

    asyncio.run(scenario())
