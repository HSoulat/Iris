"""VAT split on VAT-inclusive amounts (FR-053, FR-054, SC-016, research §13)."""

import pytest

from commerce.domain.vat import split_vat


@pytest.mark.parametrize(
    ("ttc", "rate_bp", "net", "vat"),
    [
        (1000, 2000, 833, 167),  # 833.33 rounds down
        (1500, 2000, 1250, 250),  # exact
        (1001, 1000, 910, 91),  # 910.0
        (1000, 1000, 909, 91),  # 909.09
        (1055, 550, 1000, 55),  # exact at 5.5 %
        (1000, 550, 948, 52),  # 947.87 rounds up
        (1, 2000, 1, 0),  # 0.83 rounds up
    ],
)
def test_split_rounds_the_net_amount(ttc: int, rate_bp: int, net: int, vat: int) -> None:
    split = split_vat(ttc, rate_bp)
    assert split is not None
    assert (split.net_ht, split.vat) == (net, vat)
    assert split.net_ht + split.vat == ttc


def test_exact_halves_round_to_even() -> None:
    # 5 * 10000 / 20000 = 2.5 at a 100 % rate: ties go to the even neighbour.
    assert split_vat(5, 10000).net_ht == 2
    # 7 * 10000 / 20000 = 3.5 -> 4.
    assert split_vat(7, 10000).net_ht == 4


@pytest.mark.parametrize("rate_bp", [550, 1000, 2000])
@pytest.mark.parametrize("amount", [1, 99, 833, 1000, 1500, 12345])
def test_refund_reverses_the_vat_of_the_refunded_amount(amount: int, rate_bp: int) -> None:
    payment = split_vat(amount, rate_bp)
    refund = split_vat(-amount, rate_bp)
    assert (refund.net_ht, refund.vat) == (-payment.net_ht, -payment.vat)


def test_exempt_has_no_vat() -> None:
    assert split_vat(1500, None) is None
    assert split_vat(-1500, None) is None


def test_zero_amount_has_no_vat_amount() -> None:
    split = split_vat(0, 2000)
    assert (split.net_ht, split.vat) == (0, 0)
