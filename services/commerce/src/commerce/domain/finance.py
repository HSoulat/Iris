"""Financial report lines and period totals (FR-031, FR-032, FR-035, FR-053, FR-068).

One function builds the lines and one function totals them, so the summary, the CSV, the PDF,
and the Overview figures agree by construction. Nothing here writes: reports are generated on
request and never stored (FR-034).

Line rules (research §21):

* payment lines are payments with ``confirmed_at`` set, whatever their current status, dated by
  their stored ``local_date``; their ``refund_minor`` is always 0;
* refund lines are succeeded refunds dated by their own ``local_date``, negative, and carry
  the payment's VAT snapshot (refunds reverse the VAT of the refunded amount);
* adjustment lines come from ``FinanceAdjustment`` and carry the payment's VAT snapshot;
* bookings paid with a pass and unconfirmed checkouts are never lines.
"""

from __future__ import annotations

import logging
from dataclasses import asdict, dataclass
from datetime import UTC, date
from uuid import UUID
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from commerce.domain.vat import split_vat
from commerce.identity_client import IdentityClient, IdentityUnavailable
from commerce.models import (
    FinanceAdjustment,
    PassOffer,
    Payment,
    PaymentPartySnapshot,
    Refund,
    StudentPass,
    VoucherRedemption,
)
from commerce.models.passes import PassLedgerEntry
from commerce.models.payment import default_timezone

logger = logging.getLogger(__name__)

MAX_RANGE_DAYS = 366
_KIND_ORDER = {"payment": 0, "refund": 1, "adjustment": 2}


class ReportUnavailable(Exception):
    """Names could not be resolved, so the report would be wrong; the caller answers 503."""


@dataclass(frozen=True, slots=True)
class ReportLine:
    """One financial entry. Amounts are signed minor units; VAT parts are None when exempt."""

    date: date
    reference: str
    kind: str  # payment | refund | adjustment
    student_user_id: UUID
    student_name: str | None  # None: unknown, rendered as "Former student"
    student_email: str | None
    item: str
    gross_minor: int
    discount_minor: int
    refund_minor: int
    adjustment_minor: int
    net_minor: int
    currency: str
    status: str
    original_reference: str | None
    vat_status: str
    vat_rate_bp: int | None
    amount_excl_vat_minor: int | None
    vat_minor: int | None
    is_pass_sale: bool = False
    voucher_redeemed: bool = False


@dataclass(frozen=True, slots=True)
class FinanceSummary:
    """Period totals (FinanceSummary contract); ``net = gross - discounts - refunds + adj``."""

    currency: str
    gross_minor: int
    discounts_minor: int
    refunds_minor: int
    adjustments_minor: int
    net_minor: int
    vat_collected_minor: int
    payment_count: int
    refund_count: int
    passes_sold: int
    pass_sessions_used: int
    vouchers_redeemed: int

    def as_contract(self) -> dict[str, int | str]:
        """Serialize with the contract's camelCase names."""
        names = {
            "gross_minor": "grossMinor",
            "discounts_minor": "discountsMinor",
            "refunds_minor": "refundsMinor",
            "adjustments_minor": "adjustmentsMinor",
            "net_minor": "netMinor",
            "vat_collected_minor": "vatCollectedMinor",
            "payment_count": "paymentCount",
            "refund_count": "refundCount",
            "passes_sold": "passesSold",
            "pass_sessions_used": "passSessionsUsed",
            "vouchers_redeemed": "vouchersRedeemed",
        }
        return {"currency": self.currency} | {
            names[key]: value for key, value in asdict(self).items() if key in names
        }


def summarise(
    lines: list[ReportLine], *, currency: str = "EUR", pass_sessions_used: int = 0
) -> FinanceSummary:
    """Total the lines. Refunds are reported as a positive amount, as the contract defines."""
    gross = sum(line.gross_minor for line in lines)
    discounts = sum(line.discount_minor for line in lines)
    refunds = -sum(line.refund_minor for line in lines)
    adjustments = sum(line.adjustment_minor for line in lines)
    return FinanceSummary(
        currency=lines[0].currency if lines else currency,
        gross_minor=gross,
        discounts_minor=discounts,
        refunds_minor=refunds,
        adjustments_minor=adjustments,
        net_minor=gross - discounts - refunds + adjustments,
        vat_collected_minor=sum(line.vat_minor or 0 for line in lines),
        payment_count=sum(1 for line in lines if line.kind == "payment"),
        refund_count=sum(1 for line in lines if line.kind == "refund"),
        passes_sold=sum(1 for line in lines if line.is_pass_sale),
        pass_sessions_used=pass_sessions_used,
        vouchers_redeemed=sum(1 for line in lines if line.voucher_redeemed),
    )


def _vat_parts(amount_minor: int, rate_bp: int | None) -> tuple[int | None, int | None]:
    split = split_vat(amount_minor, rate_bp)
    return (None, None) if split is None else (split.net_ht, split.vat)


async def report_lines(
    session: AsyncSession,
    from_date: date,
    to_date: date,
    *,
    identity: IdentityClient | None = None,
    lang: str = "fr",
) -> list[ReportLine]:
    """Lines whose own local date is in ``[from_date, to_date]`` (inclusive), oldest first.

    With ``identity`` the student names and emails are looked up; without it the lines carry no
    personal data, which is all the summary needs. Item labels come from the checkout snapshot in
    ``lang`` ("fr" or "en"); Studio is never called.
    """
    payments = list(
        await session.scalars(
            select(Payment).where(
                Payment.confirmed_at.is_not(None),
                Payment.local_date >= from_date,
                Payment.local_date <= to_date,
            )
        )
    )
    refunds = list(
        (
            await session.execute(
                select(Refund, Payment)
                .join(Payment, Payment.id == Refund.payment_id)
                .where(
                    Refund.status == "succeeded",
                    Refund.completed_at.is_not(None),
                    Refund.local_date >= from_date,
                    Refund.local_date <= to_date,
                )
            )
        ).all()
    )
    adjustments = list(
        (
            await session.execute(
                select(FinanceAdjustment, Payment)
                .join(Payment, Payment.id == FinanceAdjustment.payment_id)
                .where(
                    FinanceAdjustment.local_date >= from_date,
                    FinanceAdjustment.local_date <= to_date,
                )
            )
        ).all()
    )

    involved: dict[UUID, Payment] = {payment.id: payment for payment in payments}
    involved.update({payment.id: payment for _, payment in refunds})
    involved.update({payment.id: payment for _, payment in adjustments})
    people = await _people(session, {p.student_user_id for p in involved.values()}, identity)
    items = await _items(session, list(involved.values()), lang)
    redeemed = set(
        await session.scalars(
            select(VoucherRedemption.payment_id).where(
                VoucherRedemption.payment_id.in_([payment.id for payment in payments]),
                VoucherRedemption.status == "redeemed",
            )
        )
    )

    lines: list[ReportLine] = []
    for payment in payments:
        name, email = people.get(payment.student_user_id, (None, None))
        net_ht, vat = _vat_parts(payment.amount_minor, payment.vat_rate_bp)
        assert payment.local_date is not None
        lines.append(
            ReportLine(
                date=payment.local_date,
                reference=payment.reference,
                kind="payment",
                student_user_id=payment.student_user_id,
                student_name=name,
                student_email=email,
                item=items[payment.id],
                gross_minor=payment.amount_minor + payment.discount_minor,
                discount_minor=payment.discount_minor,
                refund_minor=0,
                adjustment_minor=0,
                net_minor=payment.amount_minor,
                currency=payment.currency,
                status=payment.status,
                original_reference=None,
                vat_status=payment.vat_status,
                vat_rate_bp=payment.vat_rate_bp,
                amount_excl_vat_minor=net_ht,
                vat_minor=vat,
                is_pass_sale=payment.purchase_type == "session_pass",
                voucher_redeemed=payment.id in redeemed,
            )
        )
    for refund, payment in refunds:
        name, email = people.get(payment.student_user_id, (None, None))
        net_ht, vat = _vat_parts(-refund.amount_minor, refund.vat_rate_bp)
        assert refund.local_date is not None
        lines.append(
            ReportLine(
                date=refund.local_date,
                reference=f"REF-{refund.local_date:%Y%m%d}-{refund.id.hex[:6].upper()}",
                kind="refund",
                student_user_id=payment.student_user_id,
                student_name=name,
                student_email=email,
                item=items[payment.id],
                gross_minor=0,
                discount_minor=0,
                refund_minor=-refund.amount_minor,
                adjustment_minor=0,
                net_minor=-refund.amount_minor,
                currency=payment.currency,
                status="succeeded",
                original_reference=payment.reference,
                vat_status=refund.vat_status,
                vat_rate_bp=refund.vat_rate_bp,
                amount_excl_vat_minor=net_ht,
                vat_minor=vat,
            )
        )
    for adjustment, payment in adjustments:
        name, email = people.get(payment.student_user_id, (None, None))
        net_ht, vat = _vat_parts(adjustment.amount_minor, adjustment.vat_rate_bp)
        lines.append(
            ReportLine(
                date=adjustment.local_date,
                reference=adjustment.reference,
                kind="adjustment",
                student_user_id=payment.student_user_id,
                student_name=name,
                student_email=email,
                item=items[payment.id],
                gross_minor=0,
                discount_minor=0,
                refund_minor=0,
                adjustment_minor=adjustment.amount_minor,
                net_minor=adjustment.amount_minor,
                currency=payment.currency,
                status="recorded",
                original_reference=payment.reference,
                vat_status=adjustment.vat_status,
                vat_rate_bp=adjustment.vat_rate_bp,
                amount_excl_vat_minor=net_ht,
                vat_minor=vat,
            )
        )
    lines.sort(key=lambda line: (line.date, _KIND_ORDER[line.kind], line.reference))
    return lines


async def _people(
    session: AsyncSession, student_ids: set[UUID], identity: IdentityClient | None
) -> dict[UUID, tuple[str, str]]:
    """Names and emails: identity first, then the deleted-student snapshot; others are absent."""
    if identity is None or not student_ids:
        return {}
    try:
        profiles = await identity.lookup_profiles(student_ids)
    except IdentityUnavailable:
        raise ReportUnavailable("Student names are unavailable") from None
    people = {user_id: (p.display_name, p.email) for user_id, p in profiles.items()}
    missing = student_ids - people.keys()
    if missing:
        snapshots = await session.scalars(
            select(PaymentPartySnapshot).where(PaymentPartySnapshot.student_user_id.in_(missing))
        )
        people.update({row.student_user_id: (row.name, row.email) for row in snapshots})
    return people


async def _items(session: AsyncSession, payments: list[Payment], lang: str) -> dict[UUID, str]:
    """What was bought, from the snapshot taken at checkout (research §21); no Studio call.

    Class payments show ``title (date)``; the title is the English one when ``lang`` is "en"
    and one exists. Pass sales use the snapshot, then the offer's current name. Payments that
    predate the snapshot show an empty item.
    """
    pass_names = dict(
        (
            await session.execute(
                select(StudentPass.payment_id, PassOffer.name)
                .join(PassOffer, PassOffer.id == StudentPass.offer_id)
                .where(StudentPass.payment_id.in_([p.id for p in payments]))
            )
        ).all()
    )
    items: dict[UUID, str] = {}
    for payment in payments:
        title = (payment.item_title_en if lang == "en" else None) or payment.item_title or ""
        if payment.purchase_type == "session_pass":
            items[payment.id] = title or pass_names.get(payment.id, "")
        else:
            items[payment.id] = _class_label(payment, title)
    return items


def _class_label(payment: Payment, title: str) -> str:
    starts = payment.item_starts_at
    if starts is None:
        return title
    instant = starts.replace(tzinfo=UTC) if starts.tzinfo is None else starts
    day = instant.astimezone(_zone(payment.local_timezone)).date().isoformat()
    return f"{title} ({day})" if title else day


def _zone(name: str) -> ZoneInfo:
    try:
        return ZoneInfo(name)
    except ZoneInfoNotFoundError:
        return ZoneInfo(default_timezone())


async def pass_sessions_used(session: AsyncSession, from_date: date, to_date: date) -> int:
    """Pass-ledger consumes minus restores whose stored local date is in the range.

    Each entry stores the studio zone in force when it was written (FR-068), so a later zone
    change never moves it to another period.
    """
    entries = await session.scalars(
        select(PassLedgerEntry.entry_type).where(
            PassLedgerEntry.entry_type.in_(("consume", "restore")),
            PassLedgerEntry.local_date >= from_date,
            PassLedgerEntry.local_date <= to_date,
        )
    )
    return sum(1 if entry_type == "consume" else -1 for entry_type in entries)
