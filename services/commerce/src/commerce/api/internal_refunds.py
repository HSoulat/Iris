"""Notifications-only refund read: the authoritative state behind a refund-changed hint."""

from __future__ import annotations

from datetime import datetime
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from iris_security.http import require_service
from pydantic import BaseModel, ConfigDict, Field
from pydantic.alias_generators import to_camel
from sqlalchemy import select

from commerce.api.deps import Session
from commerce.models import Payment, Refund

router = APIRouter()


class InternalRefund(BaseModel):
    """Only what the refund email needs; no provider ids, notes, or VAT data."""

    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True)

    refund_id: UUID
    payment_id: UUID
    student_id: UUID
    status: Literal["pending", "succeeded", "failed"]
    amount_minor: int = Field(gt=0)
    currency: str
    completed_at: datetime | None


@router.get(
    "/internal/v1/commerce/refunds/{refund_id}",
    operation_id="getInternalRefund",
    tags=["Internal services"],
    response_model=InternalRefund,
    response_model_by_alias=True,
    dependencies=[Depends(require_service("notifications", operation="commerce.refund.read"))],
)
async def get_refund(refund_id: UUID, session: Session) -> InternalRefund:
    """Return one refund's status and amount for the notifications service."""
    row = (
        await session.execute(
            select(Refund, Payment)
            .join(Payment, Payment.id == Refund.payment_id)
            .where(Refund.id == refund_id)
        )
    ).first()
    if row is None:
        raise HTTPException(status_code=404, detail="Refund not found")
    refund, payment = row
    return InternalRefund(
        refund_id=refund.id,
        payment_id=payment.id,
        student_id=payment.student_user_id,
        status=refund.status,
        amount_minor=refund.amount_minor,
        currency=payment.currency,
        completed_at=refund.completed_at,
    )
