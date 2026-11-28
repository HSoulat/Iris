"""Voucher responses and problems conform to contracts/openapi.yaml (feature 007, US5)."""

import asyncio
from uuid import uuid4

from fixtures.commerce_api import commerce_api, headers, migrated_url

from .test_checkout_contract import assert_schema

VOUCHERS = "/api/v1/vouchers"
NEW_VOUCHER = {
    "code": "spring-15",
    "discountType": "percentage",
    "discountValue": 1500,
    "validFrom": "2026-01-01T00:00:00Z",
    "redemptionLimit": 10,
}
NEW_FIELDS = {"code", "displayStatus", "redemptionCount", "remainingRedemptions"}


def _assert_collection(body) -> None:
    """listVouchers has an inline response schema: items are Voucher, page is PageInfo."""
    assert set(body) <= {"items", "page"}
    for item in body["items"]:
        assert_schema(item, "Voucher")
    assert_schema(body["page"], "PageInfo")


def _run(tmp_path, monkeypatch, scenario) -> None:
    url_iterator = migrated_url("sqlite", tmp_path, monkeypatch)
    url = next(url_iterator)
    try:
        asyncio.run(scenario(url))
    finally:
        next(url_iterator, None)


def _assert_problem(response, status: int, code: str | None = None, field: str | None = None):
    assert response.status_code == status
    body = response.json()
    assert_schema(body, "Problem")
    if code is not None:
        assert body["code"] == code
    if field is not None:
        assert body["field"] == field


def test_owner_voucher_responses_match_the_contract(tmp_path, monkeypatch) -> None:
    async def scenario(url: str) -> None:
        async with commerce_api(url) as harness:
            owner = headers(uuid4(), roles="owner")
            created = await harness.client.post(VOUCHERS, json=NEW_VOUCHER, headers=owner)
            assert created.status_code == 201
            assert_schema(created.json(), "Voucher")
            assert NEW_FIELDS <= set(created.json())
            assert created.json()["code"] == "SPRING-15"
            assert created.json()["remainingRedemptions"] == 10

            listed = await harness.client.get(VOUCHERS, headers=owner)
            assert listed.status_code == 200
            _assert_collection(listed.json())
            assert NEW_FIELDS <= set(listed.json()["items"][0])

            filtered = await harness.client.get(
                VOUCHERS, params={"q": "spring", "displayStatus": "active"}, headers=owner
            )
            assert filtered.status_code == 200
            assert len(filtered.json()["items"]) == 1
            _assert_collection(filtered.json())

            updated = await harness.client.patch(
                f"{VOUCHERS}/{created.json()['id']}", json={"status": "inactive"}, headers=owner
            )
            assert updated.status_code == 200
            assert_schema(updated.json(), "Voucher")
            assert NEW_FIELDS <= set(updated.json())
            assert updated.json()["displayStatus"] == "deactivated"

    _run(tmp_path, monkeypatch, scenario)


def test_professor_list_carries_the_full_code_and_writes_are_denied(tmp_path, monkeypatch) -> None:
    async def scenario(url: str) -> None:
        async with commerce_api(url) as harness:
            created = await harness.client.post(
                VOUCHERS, json=NEW_VOUCHER, headers=headers(uuid4(), roles="owner")
            )
            professor = headers(uuid4(), roles="professor")

            listed = await harness.client.get(VOUCHERS, headers=professor)
            assert listed.status_code == 200
            _assert_collection(listed.json())
            item = listed.json()["items"][0]
            assert NEW_FIELDS <= set(item)
            assert item["code"] == "SPRING-15"

            _assert_problem(
                await harness.client.post(VOUCHERS, json=NEW_VOUCHER, headers=professor), 403
            )
            _assert_problem(
                await harness.client.patch(
                    f"{VOUCHERS}/{created.json()['id']}",
                    json={"status": "inactive"},
                    headers=professor,
                ),
                403,
            )

    _run(tmp_path, monkeypatch, scenario)


def test_voucher_problems_carry_code_and_field(tmp_path, monkeypatch) -> None:
    async def scenario(url: str) -> None:
        async with commerce_api(url) as harness:
            owner = headers(uuid4(), roles="owner")
            created = await harness.client.post(VOUCHERS, json=NEW_VOUCHER, headers=owner)

            _assert_problem(
                await harness.client.post(VOUCHERS, json=NEW_VOUCHER, headers=owner),
                409,
                "voucher_code_taken",
                "code",
            )
            _assert_problem(
                await harness.client.post(
                    VOUCHERS,
                    json={**NEW_VOUCHER, "code": "BIG-150", "discountValue": 10001},
                    headers=owner,
                ),
                422,
                "voucher_percentage_too_high",
                "discountValue",
            )
            _assert_problem(
                await harness.client.post(
                    VOUCHERS,
                    json={**NEW_VOUCHER, "code": "LATE-1", "validUntil": "2025-01-01T00:00:00Z"},
                    headers=owner,
                ),
                422,
                "voucher_dates_invalid",
                "validUntil",
            )
            _assert_problem(
                await harness.client.post(
                    VOUCHERS,
                    json={
                        **NEW_VOUCHER,
                        "code": "FIXED-1",
                        "discountType": "fixed",
                        "currency": "USD",
                    },
                    headers=owner,
                ),
                422,
                "voucher_currency_mismatch",
                "currency",
            )
            _assert_problem(
                await harness.client.patch(
                    f"{VOUCHERS}/{created.json()['id']}",
                    json={"validUntil": "2025-01-01T00:00:00Z"},
                    headers=owner,
                ),
                422,
                "voucher_dates_invalid",
                "validUntil",
            )

    _run(tmp_path, monkeypatch, scenario)
