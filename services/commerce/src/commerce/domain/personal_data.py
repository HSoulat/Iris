"""One student's commerce data for the export and the account-deletion erase step (FR-059 to
FR-061).

Payments, refunds, and ledger entries are accounting records and stay. Erasing writes a
``PaymentPartySnapshot`` (name and email, kept 10 years from the deletion date) before it
forfeits the remaining pass sessions, so financial reports can still name the payer. Running it
again finds the snapshot and no balance left, and changes nothing.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from commerce.domain.pass_ledger import balance, forfeit_remaining
from commerce.identity_client import IdentityClient, IdentityUnavailable
from commerce.models import (
    PassLedgerEntry,
    Payment,
    PaymentPartySnapshot,
    Refund,
    StudentPass,
    VoucherRedemption,
)

RETENTION_YEARS = 10


class PaymentInProgress(Exception):
    """A payment is still being confirmed; erasing now could lose its outcome."""


class SnapshotUnavailable(Exception):
    """The payer could not be snapshotted, so nothing may be erased yet."""


def _iso(value: datetime | None) -> str | None:
    return value.isoformat() if value is not None else None


def retain_until(deleted_at: datetime) -> datetime:
    """The deletion date plus 10 years (29 February falls back to 28 February)."""
    try:
        return deleted_at.replace(year=deleted_at.year + RETENTION_YEARS)
    except ValueError:
        return deleted_at.replace(year=deleted_at.year + RETENTION_YEARS, day=28)


async def personal_data_slice(session: AsyncSession, user_id: UUID) -> dict[str, Any]:
    """Passes and their history, payments, refunds, and vouchers used by one student."""
    passes = list(
        await session.scalars(
            select(StudentPass)
            .where(StudentPass.student_user_id == user_id)
            .order_by(StudentPass.purchased_at, StudentPass.id)
        )
    )
    pass_items = []
    for item in passes:
        entries = await session.scalars(
            select(PassLedgerEntry)
            .where(PassLedgerEntry.student_pass_id == item.id)
            .order_by(PassLedgerEntry.created_at, PassLedgerEntry.id)
        )
        pass_items.append(
            {
                "id": str(item.id),
                "status": item.status,
                "purchasedAt": _iso(item.purchased_at),
                "validFrom": _iso(item.valid_from),
                "expiresAt": _iso(item.expires_at),
                "remainingSessions": await balance(session, item.id),
                "history": [
                    {
                        "entryType": entry.entry_type,
                        "sessionDelta": entry.session_delta,
                        "reason": entry.reason,
                        "createdAt": _iso(entry.created_at),
                    }
                    for entry in entries
                ],
            }
        )
    payments = list(
        await session.scalars(
            select(Payment)
            .where(Payment.student_user_id == user_id)
            .order_by(Payment.created_at, Payment.id)
        )
    )
    refunds = (
        list(
            await session.scalars(
                select(Refund)
                .where(Refund.payment_id.in_([payment.id for payment in payments]))
                .order_by(Refund.created_at, Refund.id)
            )
        )
        if payments
        else []
    )
    redemptions = await session.scalars(
        select(VoucherRedemption)
        .where(VoucherRedemption.student_user_id == user_id)
        .order_by(VoucherRedemption.redeemed_at, VoucherRedemption.id)
    )
    return {
        "passes": pass_items,
        "payments": [
            {
                "id": str(item.id),
                "reference": item.reference,
                "purchaseType": item.purchase_type,
                "status": item.status,
                "amountMinor": item.amount_minor,
                "discountMinor": item.discount_minor,
                "currency": item.currency,
                "createdAt": _iso(item.created_at),
            }
            for item in payments
        ],
        "refunds": [
            {
                "id": str(item.id),
                "paymentId": str(item.payment_id),
                "amountMinor": item.amount_minor,
                "reason": item.reason,
                "status": item.status,
                "completedAt": _iso(item.completed_at),
            }
            for item in refunds
        ],
        "vouchersUsed": [
            {
                "voucherOfferId": str(item.voucher_offer_id),
                "paymentId": str(item.payment_id),
                "discountMinor": item.discount_minor,
                "currency": item.currency,
                "status": item.status,
                "redeemedAt": _iso(item.redeemed_at),
            }
            for item in redemptions
        ],
    }


async def erase_student(
    session: AsyncSession,
    user_id: UUID,
    identity: IdentityClient,
    now: datetime | None = None,
) -> None:
    """Snapshot the payer (when they paid), then forfeit remaining pass sessions."""
    current_time = now or datetime.now(UTC)
    pending = await session.scalar(
        select(Payment.id)
        .where(Payment.student_user_id == user_id, Payment.status == "pending")
        .limit(1)
    )
    if pending is not None:
        raise PaymentInProgress("A payment is still being confirmed")
    if await session.get(PaymentPartySnapshot, user_id) is None:
        paid = await session.scalar(
            select(Payment.id).where(Payment.student_user_id == user_id).limit(1)
        )
        if paid is not None:
            try:
                profile = (await identity.lookup_profiles({user_id})).get(user_id)
            except IdentityUnavailable as error:
                raise SnapshotUnavailable("Identity is unavailable") from error
            if profile is None:
                raise SnapshotUnavailable("Identity has no profile to snapshot")
            session.add(
                PaymentPartySnapshot(
                    student_user_id=user_id,
                    name=profile.display_name,
                    email=profile.email,
                    retain_until=retain_until(current_time),
                )
            )
            await session.flush()
    passes = await session.scalars(
        select(StudentPass).where(
            StudentPass.student_user_id == user_id, StudentPass.status != "revoked"
        )
    )
    for item in list(passes):
        if item.status == "refunded":
            continue
        await forfeit_remaining(
            session, item, idempotency_key=f"account-deletion:{item.id}", now=current_time
        )
