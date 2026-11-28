"""Owner-only manual finance adjustments (FR-067, research §20).

An adjustment is an immutable, signed bookkeeping correction against an original payment. It
moves no money and notifies no one; VAT status, rate, and time zone are copied from the payment.
The security event ``finance.adjustment_recorded`` is written first: when identity cannot record
it, nothing is stored and the caller gets ``503``. There is deliberately no update or delete
route (the table also refuses both on PostgreSQL); a correction is a new adjustment.
"""

from __future__ import annotations

import logging
from datetime import UTC, datetime
from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, HTTPException, Request, status
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import and_, or_, select

from commerce.api.deps import IdempotencyKey, Session, iso
from commerce.api.finance import FromDate, ToDate, _check_range, _require_owner
from commerce.api.paging import (
    PAGE_SIZE,
    CursorParam,
    PageSize,
    SearchText,
    decode_cursor,
    encode_cursor,
    parse_instant,
    prefix_match,
)
from commerce.api.passes import AnyUser
from commerce.domain.vat import local_date_of
from commerce.identity_client import AuditUnavailable, IdentityClient
from commerce.models import FinanceAdjustment, Payment
from commerce.models.payment import new_reference

router = APIRouter(tags=["Commerce"])
logger = logging.getLogger(__name__)


class AdjustmentInput(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True, strict=True)

    payment_id: Annotated[UUID, Field(alias="paymentId", strict=False)]
    amount_minor: Annotated[int, Field(alias="amountMinor")]
    reason: Annotated[str, Field(min_length=1, max_length=500)]


def _contract(adjustment: FinanceAdjustment, payment: Payment) -> dict[str, Any]:
    return {
        "reference": adjustment.reference,
        "paymentReference": payment.reference,
        "amountMinor": adjustment.amount_minor,
        "currency": payment.currency,
        "reason": adjustment.reason,
        "recordedAt": iso(adjustment.recorded_at),
        "localDate": adjustment.local_date.isoformat(),
    }


@router.post(
    "/admin/finance/adjustments",
    operation_id="recordFinanceAdjustment",
    status_code=status.HTTP_201_CREATED,
)
async def record_finance_adjustment(
    body: AdjustmentInput,
    idempotency_key: IdempotencyKey,
    principal: AnyUser,
    session: Session,
    request: Request,
) -> dict[str, Any]:
    """Record one adjustment against a payment, audited before it is stored."""
    _require_owner(principal)
    if body.amount_minor == 0:
        raise HTTPException(422, "The amount must not be zero")
    payment = await session.get(Payment, body.payment_id)
    if payment is None:
        raise HTTPException(404, "Payment not found")

    now = datetime.now(UTC)
    reference = new_reference("ADJ", now)
    try:
        await IdentityClient(getattr(request.app.state, "identity_client", None)).record_audit(
            "finance.adjustment_recorded",
            actor_id=principal.user_id,
            request_id=getattr(request.state, "request_id", "unknown"),
            metadata={
                "reference": reference,
                "payment_reference": payment.reference,
                "amount_minor": body.amount_minor,
                "reason": body.reason,
            },
        )
    except AuditUnavailable:
        logger.warning("finance_adjustment_audit_unavailable")
        raise HTTPException(503, "The adjustment could not be recorded; try again") from None

    adjustment = FinanceAdjustment(
        reference=reference,
        payment_id=payment.id,
        amount_minor=body.amount_minor,
        reason=body.reason,
        vat_status=payment.vat_status,
        vat_rate_bp=payment.vat_rate_bp,
        local_timezone=payment.local_timezone,
        local_date=local_date_of(now, payment.local_timezone),
        recorded_at=now,
        recorded_by_user_id=principal.user_id,
    )
    session.add(adjustment)
    await session.commit()
    logger.info("finance_adjustment_recorded", extra={"reference": reference})
    return _contract(adjustment, payment)


@router.get("/admin/finance/adjustments", operation_id="listFinanceAdjustments")
async def list_finance_adjustments(
    principal: AnyUser,
    session: Session,
    from_date: FromDate,
    to_date: ToDate,
    q: SearchText = None,
    cursor: CursorParam = None,
    limit: PageSize = PAGE_SIZE,
) -> dict[str, Any]:
    """Adjustments whose local date falls in the period, newest first, in pages of 50.

    Ordered by ``(recordedAt, id)``; ``q`` is a prefix match on the adjustment reference.
    """
    _require_owner(principal)
    _check_range(from_date, to_date)
    statement = (
        select(FinanceAdjustment, Payment)
        .join(Payment, Payment.id == FinanceAdjustment.payment_id)
        .where(
            FinanceAdjustment.local_date >= from_date,
            FinanceAdjustment.local_date <= to_date,
        )
    )
    match = prefix_match(q, FinanceAdjustment.reference)
    if match is not None:
        statement = statement.where(match)
    if cursor:
        recorded_at, adjustment_id = decode_cursor(cursor, parse_instant, UUID)
        statement = statement.where(
            or_(
                FinanceAdjustment.recorded_at < recorded_at,
                and_(
                    FinanceAdjustment.recorded_at == recorded_at,
                    FinanceAdjustment.id < adjustment_id,
                ),
            )
        )
    rows = (
        await session.execute(
            statement.order_by(
                FinanceAdjustment.recorded_at.desc(), FinanceAdjustment.id.desc()
            ).limit(limit + 1)
        )
    ).all()
    visible = rows[:limit]
    next_cursor = (
        encode_cursor(iso(visible[-1][0].recorded_at), str(visible[-1][0].id))
        if len(rows) > limit
        else None
    )
    return {
        "items": [_contract(adjustment, payment) for adjustment, payment in visible],
        "page": {"nextCursor": next_cursor},
    }
