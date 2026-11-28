"""Owner voucher management (feature 007, US5): codes, statuses, search, problems, counters."""

import logging
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

import pytest
from fixtures.commerce_api import commerce_api, headers, migrated_url

from commerce.models import VoucherOffer, VoucherRedemption
from commerce.observability import registry
from commerce.voucher_crypto import encrypt_code

NOW = datetime.now(UTC)
OWNER = uuid4()


@pytest.fixture
def database_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url("sqlite", tmp_path, monkeypatch)


def body(code: str = "SPRING15", **extra) -> dict:
    return {
        "code": code,
        "discountType": "percentage",
        "discountValue": 1500,
        "validFrom": (NOW - timedelta(days=1)).isoformat(),
        "redemptionLimit": 5,
        **extra,
    }


def counter(action: str, outcome: str) -> float:
    return (
        registry.get_sample_value(
            "commerce_voucher_changes_total", {"action": action, "outcome": outcome}
        )
        or 0.0
    )


async def create(harness, **kwargs):
    return await harness.client.post(
        "/api/v1/vouchers", json=body(**kwargs), headers=headers(OWNER, roles="owner")
    )


async def listing(harness, query: str = "") -> list[dict]:
    response = await harness.client.get(
        f"/api/v1/vouchers{query}", headers=headers(OWNER, roles="owner")
    )
    assert response.status_code == 200, response.text
    return response.json()["items"]


async def insert(harness, code: str | None = None, **fields) -> UUID:
    voucher_id = uuid4()
    values = {
        "id": voucher_id,
        "code_ciphertext": encrypt_code(code, voucher_id) if code else None,
        "code_digest": uuid4().hex,
        "discount_type": "percentage",
        "discount_value": 1000,
        "eligibility": "all",
        "valid_from": NOW - timedelta(days=1),
        "redemption_limit": 5,
        "per_student_limit": 1,
        "status": "active",
        "version": 1,
        "created_by": OWNER,
        **fields,
    }
    async with harness.sessions() as session:
        voucher = VoucherOffer(**values)
        session.add(voucher)
        await session.commit()
        return voucher.id


def run(database_url: str, scenario) -> None:
    import asyncio

    async def main() -> None:
        async with commerce_api(database_url) as harness:
            await scenario(harness)

    asyncio.run(main())


def test_create_normalises_the_code_and_reports_counts(database_url: str) -> None:
    async def scenario(harness) -> None:
        before = counter("create", "done")
        response = await create(harness, code="  yoga-summer-15 ")
        assert response.status_code == 201, response.text
        voucher = response.json()
        assert voucher["code"] == "YOGA-SUMMER-15"
        assert voucher["displayStatus"] == "active"
        assert voucher["redemptionCount"] == 0
        # redemptionLimit is required on create, so the remainder is always limit - count.
        assert voucher["remainingRedemptions"] == 5 - voucher["redemptionCount"]
        assert counter("create", "done") == before + 1
        [listed] = await listing(harness)
        assert listed == voucher

    run(database_url, scenario)


def test_code_length_is_four_to_sixty_four(database_url: str) -> None:
    async def scenario(harness) -> None:
        assert (await create(harness, code="ABC")).status_code == 422
        assert (await create(harness, code="A" * 65)).status_code == 422
        assert (await create(harness, code="ABCD")).status_code == 201
        assert (await create(harness, code="B" * 64)).status_code == 201

    run(database_url, scenario)


def test_duplicate_code_is_a_coded_conflict_in_any_case(database_url: str) -> None:
    async def scenario(harness) -> None:
        assert (await create(harness, code="SPRING15")).status_code == 201
        before = counter("create", "rejected")
        response = await create(harness, code="spring15")
        assert response.status_code == 409
        assert (response.json()["code"], response.json()["field"]) == ("voucher_code_taken", "code")
        assert counter("create", "rejected") == before + 1
        assert len(await listing(harness)) == 1

    run(database_url, scenario)


def test_create_rejects_invalid_values_with_coded_problems(database_url: str) -> None:
    async def scenario(harness) -> None:
        high = await create(harness, discountValue=10001)
        assert high.status_code == 422
        assert (high.json()["code"], high.json()["field"]) == (
            "voucher_percentage_too_high",
            "discountValue",
        )
        assert (await create(harness, discountValue=10000)).status_code == 201
        dates = await create(
            harness, code="DATES", validUntil=(NOW - timedelta(days=2)).isoformat()
        )
        assert dates.status_code == 422
        assert (dates.json()["code"], dates.json()["field"]) == (
            "voucher_dates_invalid",
            "validUntil",
        )
        mismatch = await create(
            harness, code="FIXED", discountType="fixed", discountValue=500, currency="USD"
        )
        assert mismatch.status_code == 422
        assert (mismatch.json()["code"], mismatch.json()["field"]) == (
            "voucher_currency_mismatch",
            "currency",
        )
        missing = await create(harness, code="NOCUR", discountType="fixed", discountValue=500)
        assert missing.status_code == 422
        assert (missing.json()["code"], missing.json()["field"]) == (
            "voucher_currency_mismatch",
            "currency",
        )
        ok = await create(
            harness, code="FIXED", discountType="fixed", discountValue=500, currency="EUR"
        )
        assert ok.status_code == 201
        # Nothing was stored for the refused ones.
        assert sorted(item["code"] for item in await listing(harness)) == ["FIXED", "SPRING15"]

    run(database_url, scenario)


def test_update_dates_and_deactivation(database_url: str) -> None:
    async def scenario(harness) -> None:
        voucher = (await create(harness)).json()
        url = f"/api/v1/vouchers/{voucher['id']}"
        bad = await harness.client.patch(
            url,
            json={"validUntil": (NOW - timedelta(days=3)).isoformat()},
            headers=headers(OWNER, roles="owner"),
        )
        assert bad.status_code == 422
        assert (bad.json()["code"], bad.json()["field"]) == ("voucher_dates_invalid", "validUntil")
        before = counter("deactivate", "done")
        off = await harness.client.patch(
            url, json={"status": "inactive"}, headers=headers(OWNER, roles="owner")
        )
        assert off.status_code == 200
        assert (off.json()["code"], off.json()["displayStatus"]) == ("SPRING15", "deactivated")
        assert off.json()["redemptionCount"] == 0
        assert counter("deactivate", "done") == before + 1

    run(database_url, scenario)


def test_pre_007_vouchers_are_retired_unlisted_and_their_code_is_free(database_url: str) -> None:
    async def scenario(harness) -> None:
        retired = uuid4()
        async with harness.sessions() as session:
            from commerce.domain.vouchers import code_digest

            session.add(
                VoucherOffer(
                    id=retired,
                    code_digest=f"retired:{retired}",
                    code_ciphertext=None,
                    discount_type="percentage",
                    discount_value=1000,
                    eligibility="all",
                    valid_from=NOW - timedelta(days=1),
                    redemption_limit=5,
                    per_student_limit=1,
                    status="inactive",
                    version=1,
                    created_by=OWNER,
                )
            )
            await session.commit()
            assert code_digest("OLDCODE") != f"retired:{retired}"
        assert await listing(harness) == []
        student = uuid4()
        booking = harness.studio.add_booking(student)

        async def refusal(code: str) -> str:
            response = await harness.client.post(
                "/api/v1/vouchers/validate",
                json={
                    "code": code,
                    "purchaseType": "class_booking",
                    "purchaseReference": str(booking),
                },
                headers=headers(student),
            )
            assert response.status_code == 200
            assert response.json()["accepted"] is False
            return response.json()["rejectionReason"]

        assert await refusal("OLDCODE") == await refusal("NEVERMADE") == "Voucher is not valid"
        assert (await create(harness, code="OLDCODE")).status_code == 201
        assert [item["code"] for item in await listing(harness)] == ["OLDCODE"]

    run(database_url, scenario)


def test_search_matches_part_of_the_code_and_treats_wildcards_literally(
    database_url: str,
) -> None:
    async def scenario(harness) -> None:
        for code in ("SPRING15", "YOGA-SUMMER-15", "A_B_C_D", "50%OFF", "BACK\\SL"):
            assert (await create(harness, code=code)).status_code == 201

        async def found(q: str) -> list[str]:
            from urllib.parse import quote

            return sorted(item["code"] for item in await listing(harness, f"?q={quote(q)}"))

        assert await found("ring") == ["SPRING15"]
        assert await found("summer") == ["YOGA-SUMMER-15"]
        assert await found("%") == ["50%OFF"]
        assert await found("_") == ["A_B_C_D"]
        assert await found("\\") == ["BACK\\SL"]
        assert await found("A_B") == ["A_B_C_D"]
        assert await found("nothing") == []
        assert len(await found("")) == 5
        too_long = await harness.client.get(
            f"/api/v1/vouchers?q={'x' * 65}", headers=headers(OWNER, roles="owner")
        )
        assert too_long.status_code == 422
        exact = await harness.client.get(
            f"/api/v1/vouchers?q={'x' * 64}", headers=headers(OWNER, roles="owner")
        )
        assert exact.status_code == 200

    run(database_url, scenario)


def test_display_status_order_filters_and_studio_time_zone(database_url: str) -> None:
    async def scenario(harness) -> None:
        paris = ZoneInfo(harness.studio.timezone)
        local_now = NOW.astimezone(paris)
        assert local_now.utcoffset() is not None
        fixtures = {
            "ACTIVE": {},
            "FUTURE": {"valid_from": NOW + timedelta(hours=1)},
            "EXPIRED": {"valid_until": NOW - timedelta(minutes=1)},
            "USEDUP": {"redemption_limit": 1},
            "OFF": {"status": "inactive"},
            # Several reasons at once: deactivated wins, then not yet valid, then expired.
            "OFFFUTURE": {"status": "inactive", "valid_from": NOW + timedelta(days=1)},
            "FUTUREUSED": {"valid_from": NOW + timedelta(days=1), "redemption_limit": 1},
            "EXPIREDUSED": {"valid_until": NOW - timedelta(minutes=1), "redemption_limit": 1},
        }
        ids = {}
        for code, fields in fixtures.items():
            ids[code] = await insert(harness, code=code, **fields)
        async with harness.sessions() as session:
            for code in ("USEDUP", "FUTUREUSED", "EXPIREDUSED"):
                session.add(
                    VoucherRedemption(
                        voucher_offer_id=ids[code],
                        student_user_id=uuid4(),
                        payment_id=uuid4(),
                        discount_minor=100,
                        currency="EUR",
                        status="redeemed",
                        redeemed_at=NOW,
                    )
                )
            # A released redemption does not count.
            session.add(
                VoucherRedemption(
                    voucher_offer_id=ids["ACTIVE"],
                    student_user_id=uuid4(),
                    payment_id=uuid4(),
                    discount_minor=100,
                    currency="EUR",
                    status="released",
                    redeemed_at=NOW,
                )
            )
            session.add(
                VoucherRedemption(
                    voucher_offer_id=ids["ACTIVE"],
                    student_user_id=uuid4(),
                    payment_id=uuid4(),
                    discount_minor=100,
                    currency="EUR",
                    status="reserved",
                    redeemed_at=NOW,
                )
            )
            await session.commit()
        by_code = {item["code"]: item for item in await listing(harness)}
        assert {code: item["displayStatus"] for code, item in by_code.items()} == {
            "ACTIVE": "active",
            "FUTURE": "not_yet_valid",
            "EXPIRED": "expired",
            "USEDUP": "used_up",
            "OFF": "deactivated",
            "OFFFUTURE": "deactivated",
            "FUTUREUSED": "not_yet_valid",
            "EXPIREDUSED": "expired",
        }
        assert (
            by_code["ACTIVE"]["redemptionCount"],
            by_code["ACTIVE"]["remainingRedemptions"],
        ) == (
            1,
            4,
        )
        assert by_code["USEDUP"]["remainingRedemptions"] == 0

        async def with_display(value: str) -> list[str]:
            return sorted(
                item["code"] for item in await listing(harness, f"?displayStatus={value}")
            )

        assert await with_display("active") == ["ACTIVE"]
        assert await with_display("not_yet_valid") == ["FUTURE", "FUTUREUSED"]
        assert await with_display("expired") == ["EXPIRED", "EXPIREDUSED"]
        assert await with_display("used_up") == ["USEDUP"]
        assert await with_display("deactivated") == ["OFF", "OFFFUTURE"]
        invalid = await harness.client.get(
            "/api/v1/vouchers?displayStatus=bogus", headers=headers(OWNER, roles="owner")
        )
        assert invalid.status_code == 422
        # The stored-status filter still works.
        assert sorted(item["code"] for item in await listing(harness, "?status=inactive")) == [
            "OFF",
            "OFFFUTURE",
        ]
        combined = await listing(harness, "?status=active&displayStatus=expired&q=used")
        assert [item["code"] for item in combined] == ["EXPIREDUSED"]

    run(database_url, scenario)


def test_validity_is_judged_at_the_instant_in_the_studio_time_zone(database_url: str) -> None:
    async def scenario(harness) -> None:
        # Starts in 30 minutes: not yet valid whatever zone the offset is written in.
        start = (NOW + timedelta(minutes=30)).astimezone(ZoneInfo("Europe/Paris"))
        created = await create(harness, validFrom=start.isoformat())
        assert created.status_code == 201
        assert created.json()["displayStatus"] == "not_yet_valid"
        end = (NOW + timedelta(minutes=30)).astimezone(ZoneInfo("America/New_York"))
        later = await create(harness, code="ENDS", validUntil=end.isoformat())
        assert later.json()["displayStatus"] == "active"

    run(database_url, scenario)


def test_logs_carry_no_voucher_codes(database_url: str, caplog: pytest.LogCaptureFixture) -> None:
    async def scenario(harness) -> None:
        with caplog.at_level(logging.DEBUG):
            await create(harness, code="SECRETPROMO")
            await create(harness, code="secretpromo")
            await listing(harness, "?q=secretpromo")
        assert "SECRETPROMO" not in caplog.text.upper()

    run(database_url, scenario)


def test_stored_row_holds_no_plaintext_code_and_validate_still_redeems(
    database_url: str,
) -> None:
    async def scenario(harness) -> None:
        from sqlalchemy import text

        from commerce.domain.vouchers import code_digest

        response = await create(harness, code="spring15")
        assert response.status_code == 201
        assert response.json()["code"] == "SPRING15"
        async with harness.sessions() as session:
            columns = (
                await session.execute(text("SELECT * FROM commerce_voucher_offers"))
            ).mappings()
            (row,) = list(columns)
        assert "code_display" not in row
        assert row["code_digest"] == code_digest("spring15") != code_digest("SPRING15x")
        assert not any("SPRING15" in str(value).upper() for value in row.values())
        student = uuid4()
        booking = harness.studio.add_booking(student)
        accepted = await harness.client.post(
            "/api/v1/vouchers/validate",
            json={
                "code": " Spring15 ",
                "purchaseType": "class_booking",
                "purchaseReference": str(booking),
            },
            headers=headers(student),
        )
        assert accepted.status_code == 200 and accepted.json()["accepted"] is True

    run(database_url, scenario)


def test_search_paginates_over_matches_only(database_url: str) -> None:
    async def scenario(harness) -> None:
        # Explicit creation instants: SQLite's server default has one-second resolution.
        for index in range(7):
            for offset, prefix in enumerate(("PROMO", "OTHER")):
                await insert(
                    harness,
                    code=f"{prefix}{index}",
                    created_at=NOW - timedelta(minutes=10 - index, seconds=offset),
                )
        seen: list[str] = []
        cursor = ""
        while True:
            response = await harness.client.get(
                f"/api/v1/vouchers?q=promo&limit=3{cursor}", headers=headers(OWNER, roles="owner")
            )
            assert response.status_code == 200, response.text
            body = response.json()
            seen += [item["code"] for item in body["items"]]
            if not body["page"]["nextCursor"]:
                break
            cursor = f"&cursor={body['page']['nextCursor']}"
        assert seen == [f"PROMO{index}" for index in reversed(range(7))]

    run(database_url, scenario)
