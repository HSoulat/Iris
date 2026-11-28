"""Voucher display status, search escaping, and list filter (feature 007, FR-021/FR-022)."""

from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session

from commerce.domain.vouchers import (
    VoucherValidationError,
    check_dates,
    display_status,
    display_status_expr,
    normalize_query,
    remaining_redemptions,
    voucher_code,
    voucher_list_statement,
)
from commerce.models import Base, VoucherOffer, VoucherRedemption
from commerce.voucher_crypto import encrypt_code

NOW = datetime(2026, 7, 1, 12, 0, tzinfo=UTC)
PARIS = "Europe/Paris"


def make(code: str | None = None, **overrides: object) -> VoucherOffer:
    values: dict[str, object] = {
        "id": uuid4(),
        "code_digest": uuid4().hex,
        "discount_type": "percentage",
        "discount_value": 1000,
        "eligibility": "all",
        "valid_from": NOW - timedelta(days=1),
        "valid_until": NOW + timedelta(days=1),
        "redemption_limit": 5,
        "per_student_limit": 1,
        "status": "active",
        "version": 1,
        "created_by": uuid4(),
    }
    values.update(overrides)
    if code is not None:
        values["code_ciphertext"] = encrypt_code(code, values["id"])  # type: ignore[arg-type]
    return VoucherOffer(**values)


def test_active_by_default() -> None:
    assert display_status(make(), 0, NOW, PARIS) == "active"


def test_stored_inactive_and_locked_are_deactivated() -> None:
    assert display_status(make(status="inactive"), 0, NOW, PARIS) == "deactivated"
    assert display_status(make(locked_at=NOW), 0, NOW, PARIS) == "deactivated"


def test_order_deactivated_before_dates_and_usage() -> None:
    voucher = make(status="inactive", valid_from=NOW + timedelta(days=1), redemption_limit=1)
    assert display_status(voucher, 1, NOW, PARIS) == "deactivated"


def test_order_not_yet_valid_before_expired_and_used_up() -> None:
    voucher = make(valid_from=NOW + timedelta(days=1), valid_until=NOW + timedelta(days=2))
    assert display_status(voucher, 99, NOW, PARIS) == "not_yet_valid"


def test_order_expired_before_used_up() -> None:
    voucher = make(valid_until=NOW - timedelta(seconds=1), redemption_limit=2)
    assert display_status(voucher, 2, NOW, PARIS) == "expired"


def test_used_up_at_the_limit() -> None:
    assert display_status(make(redemption_limit=2), 1, NOW, PARIS) == "active"
    assert display_status(make(redemption_limit=2), 2, NOW, PARIS) == "used_up"


def test_boundary_dates() -> None:
    # valid_from == now is already valid; valid_until == now is already expired.
    assert display_status(make(valid_from=NOW), 0, NOW, PARIS) == "active"
    assert display_status(make(valid_until=NOW), 0, NOW, PARIS) == "expired"
    just_before = NOW - timedelta(microseconds=1)
    assert display_status(make(valid_from=NOW), 0, just_before, PARIS) == "not_yet_valid"


def test_studio_time_zone_does_not_move_the_instant() -> None:
    # 22:00 UTC on 30 June is already 1 July (00:00) in Paris; instants decide, in any zone.
    voucher = make(valid_from=datetime(2026, 6, 30, 22, 0, tzinfo=UTC))
    now = datetime(2026, 6, 30, 22, 0, tzinfo=UTC)
    for zone in ("UTC", PARIS, "America/New_York", "Pacific/Auckland"):
        assert display_status(voucher, 0, now, zone) == "active"
        assert display_status(voucher, 0, now - timedelta(seconds=1), zone) == "not_yet_valid"


def test_naive_stored_dates_are_read_as_utc() -> None:
    voucher = make(valid_from=(NOW - timedelta(hours=1)).replace(tzinfo=None))
    assert display_status(voucher, 0, NOW, PARIS) == "active"


def test_remaining() -> None:
    assert remaining_redemptions(make(redemption_limit=5), 2) == 3


def test_dates_must_be_ordered() -> None:
    check_dates(NOW, None)
    with pytest.raises(VoucherValidationError) as error:
        check_dates(NOW, NOW)
    assert (error.value.code, error.value.field, error.value.status_code) == (
        "voucher_dates_invalid",
        "validUntil",
        422,
    )


def test_normalize_query() -> None:
    assert normalize_query("  ring ") == "RING"
    assert normalize_query("   ") is None
    assert normalize_query(None) is None
    assert normalize_query("x" * 64) == "X" * 64
    with pytest.raises(ValueError):
        normalize_query("x" * 65)


def test_list_statement_matches_python_status() -> None:
    engine = create_engine("sqlite://")
    Base.metadata.create_all(engine)
    codes = {
        "SPRING15": make("SPRING15"),
        "PCT%OFF": make("PCT%OFF"),
        "PCTXOFF": make("PCTXOFF"),
        "A_B": make("A_B"),
        "AXB": make("AXB"),
        "BACK\\SLASH": make("BACK\\SLASH"),
        "OFF": make("OFF", status="inactive"),
        "LOCKED": make("LOCKED", locked_at=NOW),
        "FUTURE": make(
            "FUTURE",
            valid_from=NOW + timedelta(days=1),
            valid_until=NOW + timedelta(days=2),
        ),
        "OLD": make(
            "OLD",
            valid_from=NOW - timedelta(days=3),
            valid_until=NOW - timedelta(days=1),
        ),
        "FULL": make("FULL", redemption_limit=1),
        "RETIRED": make(),
    }
    with Session(engine) as session:
        session.add_all(codes.values())
        session.flush()
        for status in ("redeemed", "released"):
            session.add(
                VoucherRedemption(
                    voucher_offer_id=codes["FULL"].id,
                    student_user_id=uuid4(),
                    payment_id=uuid4(),
                    discount_minor=1,
                    currency="EUR",
                    status=status,
                    redeemed_at=NOW,
                )
            )
        session.flush()

        def found(**kwargs: object) -> set[str]:
            rows = session.execute(voucher_list_statement(now=NOW, **kwargs)).all()  # type: ignore[arg-type]
            return {voucher_code(row[0]) for row in rows}

        assert "RETIRED" not in found()
        assert found(status="inactive") == {"OFF"}
        for label, expected in {
            "deactivated": {"OFF", "LOCKED"},
            "not_yet_valid": {"FUTURE"},
            "expired": {"OLD"},
            "used_up": {"FULL"},
        }.items():
            assert found(display=label) == expected, label
        # SQL CASE and Python function agree for every voucher.
        stmt = select(VoucherOffer, display_status_expr(NOW)).where(
            VoucherOffer.code_ciphertext.is_not(None)
        )
        for voucher, sql_status in session.execute(stmt).all():
            used = 1 if voucher_code(voucher) == "FULL" else 0
            assert sql_status == display_status(voucher, used, NOW, PARIS)
