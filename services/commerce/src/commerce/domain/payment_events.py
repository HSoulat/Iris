"""Verified provider-event processing, booking settlement, and idempotent refunds.

Payment state is committed before Studio is called. If Studio is unreachable the payment
keeps ``settlement_status='pending'`` and the worker retries with the same keys. A verified
payment for an expired reservation is never confirmed: Commerce refunds it in full with the
stable ``late-success:<payment_id>`` key and the booking stays expired.
"""

from __future__ import annotations

import logging
from datetime import UTC, datetime, timedelta

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from commerce.domain.pass_lifecycle import grant_purchased_pass
from commerce.domain.vat import local_date_of, studio_timezone
from commerce.domain.vouchers import settle_redemption
from commerce.events.payment_events import record_payment_event, record_refund_event
from commerce.models import Payment, ProviderEvent, Refund
from commerce.providers.payment_provider import PaymentProvider, VerifiedProviderEvent
from commerce.studio_client import StudioClient, StudioUnavailable

logger = logging.getLogger(__name__)
LATE_PAYMENT_REASON = "late_payment_after_reservation_expiry"
_RETRY_BASE = timedelta(seconds=2)
_RETRY_MAX = timedelta(minutes=15)
_MAX_REFUND_ATTEMPTS = 12


async def record_provider_event(
    session: AsyncSession, provider: str, event: VerifiedProviderEvent
) -> bool:
    """Record a verified event once; return False for a replayed provider event ID."""
    existing = await session.scalar(
        select(ProviderEvent.id).where(
            ProviderEvent.provider == provider,
            ProviderEvent.provider_event_id == event.event_id,
        )
    )
    if existing is not None:
        return False
    session.add(
        ProviderEvent(
            provider=provider, provider_event_id=event.event_id, event_type=event.event_type
        )
    )
    await session.flush()
    return True


async def apply_provider_event(
    session: AsyncSession, provider: PaymentProvider, event: VerifiedProviderEvent
) -> Payment | None:
    """Apply a verified, first-seen event to payment/refund state in the caller's transaction."""
    now = datetime.now(UTC)
    if event.event_type.startswith("refund."):
        await _apply_refund_event(session, provider.name, event, now)
        return None
    if not event.provider_payment_id:
        return None
    payment = await session.scalar(
        select(Payment)
        .where(
            Payment.provider == provider.name,
            Payment.provider_payment_id == event.provider_payment_id,
        )
        .with_for_update()
    )
    if payment is None:
        logger.warning("Provider event references an unknown payment")
        return None

    if event.event_type == "payment.succeeded" and payment.status == "pending":
        payment.status = "confirmed"
        payment.confirmed_at = now
        payment.local_date = local_date_of(now, payment.local_timezone)
        _bump(payment, now)
        await record_payment_event(
            session, payment, "commerce.payment.confirmed", now, payment.version
        )
        await settle_redemption(session, payment)
        if payment.purchase_type == "class_booking":
            payment.settlement_status = "pending"
        else:
            await grant_purchased_pass(session, payment, now)
    elif (
        event.event_type in ("payment.failed", "payment.cancelled") and payment.status == "pending"
    ):
        payment.status = "failed" if event.event_type == "payment.failed" else "cancelled"
        _bump(payment, now)
        await record_payment_event(
            session, payment, "commerce.payment.failed", now, payment.version
        )
        await settle_redemption(session, payment)
        if payment.purchase_type == "class_booking":
            payment.settlement_status = "pending"
    await session.flush()
    return payment


async def complete_free_payment(session: AsyncSession, payment: Payment, now: datetime) -> None:
    """Confirm a payment whose final amount is 0 without a provider (feature 010 T120).

    Follows the same steps as a verified ``payment.succeeded`` event: the payment is confirmed,
    the voucher redemption is finalized, a class booking waits for Studio settlement, and a
    pass is issued. The caller settles with Studio afterwards, as the webhook does.
    """
    payment.status = "confirmed"
    payment.confirmed_at = now
    payment.local_date = local_date_of(now, payment.local_timezone)
    _bump(payment, now)
    await record_payment_event(session, payment, "commerce.payment.confirmed", now, payment.version)
    await settle_redemption(session, payment)
    if payment.purchase_type == "class_booking":
        payment.settlement_status = "pending"
    else:
        await grant_purchased_pass(session, payment, now)
    await session.flush()


async def settle_with_studio(
    session: AsyncSession,
    payment: Payment,
    studio: StudioClient,
    provider: PaymentProvider | None,
) -> None:
    """Tell Studio the payment outcome; on rejection refund the late payment exactly once.

    A free payment (0 amount) has nothing to refund, so it needs no provider.
    """
    if payment.purchase_type != "class_booking" or payment.settlement_status != "pending":
        return
    now = datetime.now(UTC)
    try:
        if payment.status == "confirmed":
            booking = await studio.confirm(
                payment.purchase_reference,
                settlement_type="payment",
                reference=payment.id,
                idempotency_key=f"payment:{payment.id}",
            )
            if booking is not None:
                payment.settlement_status = "confirmed"
            else:
                payment.settlement_status = "rejected"
                if payment.amount_minor > 0 and provider is not None:
                    refund = await request_refund(
                        session,
                        payment,
                        reason=LATE_PAYMENT_REASON,
                        idempotency_key=f"late-success:{payment.id}",
                        amount_minor=payment.amount_minor,
                        now=now,
                        studio=studio,
                    )
                    await submit_refund(session, refund, payment, provider)
        elif payment.status in ("failed", "cancelled"):
            await studio.expire(
                payment.purchase_reference,
                reason="payment_failed" if payment.status == "failed" else "payment_cancelled",
                idempotency_key=f"payment:{payment.id}:release",
            )
            payment.settlement_status = "released"
    except StudioUnavailable:
        logger.warning("Studio settlement deferred for retry")
        return
    _bump(payment, now)
    await session.flush()


async def request_refund(
    session: AsyncSession,
    payment: Payment,
    *,
    reason: str,
    idempotency_key: str,
    amount_minor: int,
    now: datetime | None = None,
    policy_override: bool = False,
    note: str | None = None,
    studio: StudioClient | None = None,
) -> Refund:
    """Create (or return) the refund for a stable key; never more than the captured amount.

    The refund copies its payment's VAT status and rate, never the current setting (FR-053),
    and records the studio time zone in force now (FR-068).
    """
    existing = await session.scalar(select(Refund).where(Refund.idempotency_key == idempotency_key))
    if existing is not None:
        return existing
    if amount_minor > await refundable_remaining(session, payment):
        raise ValueError("Refund would exceed the captured amount")
    refund = Refund(
        payment_id=payment.id,
        amount_minor=amount_minor,
        reason=reason,
        status="pending",
        idempotency_key=idempotency_key,
        attempts=0,
        next_attempt_at=now or datetime.now(UTC),
        version=1,
        policy_override=policy_override,
        note=note,
        vat_status=payment.vat_status,
        vat_rate_bp=payment.vat_rate_bp,
        local_timezone=await studio_timezone(studio),
    )
    session.add(refund)
    await session.flush()
    await record_refund_event(session, payment, refund, now or datetime.now(UTC), refund.version)
    return refund


async def refundable_remaining(session: AsyncSession, payment: Payment) -> int:
    """The captured amount minus every refund that is pending or succeeded (FR-066)."""
    already = await session.scalar(
        select(func.coalesce(func.sum(Refund.amount_minor), 0)).where(
            Refund.payment_id == payment.id, Refund.status != "failed"
        )
    )
    return max(payment.amount_minor - int(already or 0), 0)


async def request_remaining_refund(
    session: AsyncSession,
    payment: Payment,
    *,
    reason: str,
    idempotency_key: str,
    now: datetime,
    policy_override: bool = False,
    studio: StudioClient | None = None,
) -> Refund | None:
    """Refund what partial refunds left (FR-066); ``None`` when nothing remains.

    A replayed key returns its original refund so the caller can resubmit it; a new key on a
    payment that is already refunded in full creates nothing and needs no provider call.
    """
    existing = await session.scalar(select(Refund).where(Refund.idempotency_key == idempotency_key))
    if existing is not None:
        return existing
    remaining = await refundable_remaining(session, payment)
    if remaining == 0:
        return None
    return await request_refund(
        session,
        payment,
        reason=reason,
        idempotency_key=idempotency_key,
        amount_minor=remaining,
        now=now,
        policy_override=policy_override,
        studio=studio,
    )


async def submit_refund(
    session: AsyncSession, refund: Refund, payment: Payment, provider: PaymentProvider
) -> None:
    """Submit a pending refund with its stable key; failures are retried with that key."""
    if refund.status != "pending" or refund.provider_refund_id is not None:
        return
    now = datetime.now(UTC)
    refund.attempts += 1
    try:
        submission = await provider.refund(
            provider_payment_id=payment.provider_payment_id or "",
            amount_minor=refund.amount_minor,
            idempotency_key=refund.idempotency_key,
        )
    except Exception:  # Provider adapters may raise transport-specific errors.
        refund.last_error_code = "provider_error"
        if refund.attempts >= _MAX_REFUND_ATTEMPTS:
            refund.status = "failed"
            refund.version += 1
            await record_refund_event(session, payment, refund, now, refund.version)
        else:
            refund.next_attempt_at = now + min(
                _RETRY_BASE * (2 ** (refund.attempts - 1)), _RETRY_MAX
            )
        await session.flush()
        return
    refund.provider_refund_id = submission.provider_refund_id
    if submission.status in ("succeeded", "failed"):
        await _finish_refund(session, refund, payment, submission.status, now)
    await session.flush()


async def _apply_refund_event(
    session: AsyncSession, provider_name: str, event: VerifiedProviderEvent, now: datetime
) -> None:
    if not event.provider_refund_id:
        return
    refund = await session.scalar(
        select(Refund).where(Refund.provider_refund_id == event.provider_refund_id)
    )
    if refund is None or refund.status != "pending":
        return
    payment = await session.get(Payment, refund.payment_id)
    if payment is None or payment.provider != provider_name:
        return
    status = "succeeded" if event.event_type == "refund.succeeded" else "failed"
    await _finish_refund(session, refund, payment, status, now)


async def _finish_refund(
    session: AsyncSession, refund: Refund, payment: Payment, status: str, now: datetime
) -> None:
    refund.status = status
    refund.version += 1
    refund.last_error_code = None if status == "succeeded" else "provider_declined"
    if status == "succeeded":
        refund.completed_at = now
        refund.local_date = local_date_of(now, refund.local_timezone)
    await session.flush()
    if status == "succeeded":
        refunded = await session.scalar(
            select(func.coalesce(func.sum(Refund.amount_minor), 0)).where(
                Refund.payment_id == payment.id, Refund.status == "succeeded"
            )
        )
        fully = int(refunded or 0) >= payment.amount_minor
        payment.status = "refunded" if fully else "partially_refunded"
        _bump(payment, now)
        await session.flush()
    await record_refund_event(session, payment, refund, now, refund.version)


def _bump(payment: Payment, now: datetime) -> None:
    payment.version += 1
    payment.updated_at = now
