"""Studio-only commerce facts: whether any payment exists (currency lock, FR-068)."""

from __future__ import annotations

from fastapi import APIRouter, Depends
from iris_security.http import require_service
from sqlalchemy import select

from commerce.api.deps import Session
from commerce.models import Payment

router = APIRouter()


@router.get(
    "/internal/v1/commerce/payment-facts",
    operation_id="getPaymentFacts",
    tags=["Internal services"],
    dependencies=[Depends(require_service("studio", operation="commerce.payment_facts.read"))],
)
async def get_payment_facts(session: Session) -> dict[str, bool]:
    """Report only whether a payment exists; no amounts or personal data leave commerce."""
    first = await session.scalar(select(Payment.id).limit(1))
    return {"hasPayments": first is not None}
