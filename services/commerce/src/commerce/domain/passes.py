"""Owner-managed pass offers and student pass refunds (zero sessions used only)."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from sqlalchemy import exists, select
from sqlalchemy.ext.asyncio import AsyncSession

from commerce.domain.pass_ledger import PassLedgerError, lock_pass, refund_unused
from commerce.domain.payment_events import request_remaining_refund
from commerce.domain.vat import studio_timezone
from commerce.events.pass_events import record_pass_balance_event
from commerce.models import PassOffer, Payment, Refund, StudentPass

_OFFER_TRANSITIONS = {
    "draft": {"draft", "published", "archived"},
    "published": {"published", "archived"},
    "archived": {"archived", "published"},
}


class OfferError(Exception):
    def __init__(self, detail: str, status_code: int = 409) -> None:
        super().__init__(detail)
        self.detail = detail
        self.status_code = status_code


async def create_offer(session: AsyncSession, owner_id, data: dict[str, Any]) -> PassOffer:
    offer = PassOffer(
        name=data["name"].strip(),
        description=data.get("description", ""),
        session_count=data["sessionCount"],
        validity_days=data["validityDays"],
        price_minor=data["priceMinor"],
        currency=data["currency"].upper(),
        status=data.get("status", "draft"),
        version=1,
        created_by=owner_id,
    )
    session.add(offer)
    await session.flush()
    return offer


async def update_offer(
    session: AsyncSession, offer: PassOffer, changes: dict[str, Any]
) -> PassOffer:
    """Published offers keep their terms (existing buyers rely on them); only status moves."""
    status = changes.pop("status", offer.status)
    if status not in _OFFER_TRANSITIONS[offer.status]:
        raise OfferError(f"Cannot move an offer from {offer.status} to {status}")
    if changes and offer.status != "draft":
        raise OfferError("Only draft offers can change their terms; archive and create a new one")
    columns = {
        "name": "name",
        "sessionCount": "session_count",
        "validityDays": "validity_days",
        "priceMinor": "price_minor",
    }
    for field, value in changes.items():
        setattr(offer, columns[field], value)
    offer.status = status
    offer.version += 1
    await session.flush()
    return offer


async def refund_pass(
    session: AsyncSession, pass_id, student_id, idempotency_key: str, studio=None
) -> Refund | None:
    """Revoke an unused paid pass once and refund what partial refunds left of its payment.

    Returns ``None`` when nothing remains to refund (FR-066): no provider call is needed.
    """
    student_pass = await lock_pass(session, pass_id)
    if student_pass.student_user_id != student_id:
        raise PassLedgerError("Pass not found", 404)
    if student_pass.payment_id is None:
        raise PassLedgerError("Only purchased passes can be refunded")
    payment = await session.get(Payment, student_pass.payment_id)
    if payment is None or payment.status not in ("confirmed", "partially_refunded", "refunded"):
        raise PassLedgerError("The pass payment is not refundable")
    now = datetime.now(UTC)
    await refund_unused(
        session,
        student_pass,
        idempotency_key=f"pass-refund:{student_pass.id}",
        now=now,
        timezone=await studio_timezone(studio),
    )
    refund = await request_remaining_refund(
        session,
        payment,
        reason="unused_pass",
        idempotency_key=f"pass-refund:{student_pass.id}",
        now=now,
        studio=studio,
    )
    await record_pass_balance_event(session, student_pass, now)
    del idempotency_key  # The pass ID scopes the refund key so any retry is a no-op.
    return refund


async def offer_redemptions(session: AsyncSession) -> dict[Any, int]:
    """Count passes issued per offer (aggregate only, no student data)."""
    counts: dict[Any, int] = {}
    for offer_id in await session.scalars(select(StudentPass.offer_id)):
        if offer_id is not None:
            counts[offer_id] = counts.get(offer_id, 0) + 1
    return counts


async def offer_in_use(session: AsyncSession, offer_id) -> bool:
    """True when a pass or a session-pass checkout (any status) refers to the offer."""
    return bool(
        await session.scalar(
            select(
                exists().where(StudentPass.offer_id == offer_id)
                | exists().where(
                    Payment.purchase_type == "session_pass",
                    Payment.purchase_reference == offer_id,
                )
            )
        )
    )
