"""Outbox events for payment and refund transitions; no provider payloads.

Refund events also carry the refunded amount, currency, and reason so the student can be told
what came back (FR-066); they stay change hints, the authenticated REST read is the truth.
"""

from datetime import datetime
from uuid import uuid4

from sqlalchemy.ext.asyncio import AsyncSession

from commerce.events.outbox import enqueue_event
from commerce.models import Payment, Refund

_PAYMENT_EVENTS = frozenset({"commerce.payment.confirmed", "commerce.payment.failed"})


async def record_payment_event(
    session: AsyncSession, payment: Payment, event_type: str, occurred_at: datetime, version: int
) -> None:
    """Enqueue a payment hint routed to the paying student."""
    if event_type not in _PAYMENT_EVENTS:
        raise ValueError(f"Unsupported payment event type: {event_type}")
    await enqueue_event(
        session,
        event_id=uuid4(),
        event_type=event_type,
        aggregate_type="payment",
        aggregate_id=payment.id,
        aggregate_version=version,
        occurred_at=occurred_at,
        data={"studentId": str(payment.student_user_id), "paymentId": str(payment.id)},
    )


async def record_refund_event(
    session: AsyncSession, payment: Payment, refund: Refund, occurred_at: datetime, version: int
) -> None:
    """Enqueue a refund-status hint so the student refetches checkout/payment state."""
    await enqueue_event(
        session,
        event_id=uuid4(),
        event_type="commerce.refund.status.changed",
        aggregate_type="refund",
        aggregate_id=refund.id,
        aggregate_version=version,
        occurred_at=occurred_at,
        data={
            "studentId": str(payment.student_user_id),
            "paymentId": str(payment.id),
            "amountMinor": refund.amount_minor,
            "currency": payment.currency,
            "reason": refund.reason,
        },
    )
