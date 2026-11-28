"""Pass-offer pricing and the one-time grant of a purchased pass after verified payment."""

from __future__ import annotations

from datetime import datetime, timedelta
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from commerce.domain.pass_ledger import grant
from commerce.events.pass_events import record_pass_balance_event
from commerce.models import PassOffer, Payment, StudentPass


async def session_pass_price(session: AsyncSession, offer_id: UUID) -> tuple[int, str] | None:
    """Return (price, currency) for a published offer, or None when not purchasable."""
    offer = await session.get(PassOffer, offer_id)
    if offer is None or offer.status != "published":
        return None
    return offer.price_minor, offer.currency


async def grant_purchased_pass(
    session: AsyncSession, payment: Payment, now: datetime
) -> StudentPass | None:
    """Issue the pass for a confirmed session_pass payment exactly once (keyed by payment)."""
    if payment.purchase_type != "session_pass" or payment.status != "confirmed":
        return None
    existing = await session.scalar(select(StudentPass).where(StudentPass.payment_id == payment.id))
    if existing is not None:
        return existing
    offer = await session.get(PassOffer, payment.purchase_reference)
    if offer is None:
        raise ValueError("Paid pass offer no longer exists")
    student_pass = StudentPass(
        offer_id=offer.id,
        student_user_id=payment.student_user_id,
        payment_id=payment.id,
        purchased_at=now,
        valid_from=now,
        expires_at=now + timedelta(days=offer.validity_days),
        status="active",
    )
    session.add(student_pass)
    await session.flush()
    await grant(
        session,
        student_pass,
        offer.session_count,
        idempotency_key=f"pass-grant:{payment.id}",
        created_by="payment",
        now=now,
        timezone=payment.local_timezone,
    )
    await record_pass_balance_event(session, student_pass, now)
    return student_pass
