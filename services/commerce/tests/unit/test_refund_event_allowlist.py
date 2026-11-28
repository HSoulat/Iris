"""The refund event may carry amount, currency, and reason, and nothing else (FR-066)."""

from uuid import uuid4

import pytest
from iris_events.orm import validate_event_data

BASE = {"studentId": str(uuid4()), "paymentId": str(uuid4())}


def test_refund_event_accepts_amount_currency_and_reason() -> None:
    validate_event_data(
        "commerce.refund.status.changed",
        {**BASE, "amountMinor": 500, "currency": "EUR", "reason": "owner_partial"},
    )
    validate_event_data("commerce.refund.status.changed", BASE)  # older producers still pass


@pytest.mark.parametrize(
    "extra",
    [
        {"amountMinor": 0},
        {"amountMinor": True},
        {"amountMinor": "5"},
        {"currency": "eur"},
        {"reason": "Free text, with spaces"},
        {"note": "owner note"},
    ],
)
def test_refund_event_rejects_unsafe_values(extra: dict) -> None:
    with pytest.raises(ValueError):
        validate_event_data("commerce.refund.status.changed", {**BASE, **extra})


def test_other_events_still_refuse_amounts() -> None:
    with pytest.raises(ValueError):
        validate_event_data("commerce.payment.confirmed", {**BASE, "amountMinor": 5})
