"""Studio-only booking compensation: refunds and pass-session restoration."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response, status
from iris_security.http import require_service
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select

from commerce.api.deps import Provider, Session, Studio
from commerce.domain.pass_ledger import PassLedgerError, lock_pass, restore
from commerce.domain.payment_events import request_remaining_refund, submit_refund
from commerce.domain.vat import studio_timezone
from commerce.events.pass_events import record_pass_balance_event
from commerce.models import PassApplication, Payment

router = APIRouter()


class SettlementInput(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    booking_id: Annotated[UUID, Field(alias="bookingId")]
    class_cancellation_id: Annotated[UUID | None, Field(alias="classCancellationId")] = None
    reason: Annotated[str, Field(pattern="^(student_cancellation|class_cancellation)$")]
    compensation: Annotated[str, Field(pattern="^(refund_payment|restore_pass_session|none)$")]
    idempotency_key: Annotated[str, Field(alias="idempotencyKey", min_length=1, max_length=128)]
    # The owner's "refund anyway" inside 24 hours (FR-056). Studio decides eligibility; the flag
    # is kept on the refund so the override stays visible in support and reports.
    policy_override: Annotated[bool, Field(alias="policyOverride")] = False


@router.post(
    "/internal/v1/commerce/booking-settlements",
    operation_id="settleBookingCompensation",
    status_code=status.HTTP_202_ACCEPTED,
    tags=["Internal services"],
    dependencies=[
        Depends(require_service("studio", operation="commerce.booking_settlements.create"))
    ],
)
async def settle_booking_compensation(
    body: SettlementInput, session: Session, provider: Provider, studio: Studio
) -> Response:
    """Studio decides eligibility (cutoff or class cancellation); retries are idempotent."""
    now = datetime.now(UTC)
    if body.compensation == "refund_payment":
        payment = await session.scalar(
            select(Payment).where(
                Payment.purchase_type == "class_booking",
                Payment.purchase_reference == body.booking_id,
                Payment.status.in_(("confirmed", "partially_refunded", "refunded")),
                Payment.settlement_status == "confirmed",
            )
        )
        if payment is None:
            raise HTTPException(409, "No settled payment exists for this booking")
        try:
            # Partial refunds already paid out are not refunded again (FR-066); with nothing
            # left the settlement succeeds without a provider call.
            refund = await request_remaining_refund(
                session,
                payment,
                reason=body.reason,
                idempotency_key=body.idempotency_key,
                now=now,
                policy_override=body.policy_override,
                studio=studio,
            )
        except ValueError:
            raise HTTPException(409, "Payment has already been refunded") from None
        await session.commit()
        if refund is not None:
            await submit_refund(session, refund, payment, provider)
            await session.commit()
    elif body.compensation == "restore_pass_session":
        application = await session.scalar(
            select(PassApplication).where(
                PassApplication.booking_id == body.booking_id,
                PassApplication.status == "confirmed",
            )
        )
        if application is None:
            raise HTTPException(409, "No pass session was consumed for this booking")
        try:
            student_pass = await lock_pass(session, application.student_pass_id)
            await restore(
                session,
                student_pass,
                booking_id=body.booking_id,
                idempotency_key=body.idempotency_key,
                reason=body.reason,
                class_cancellation_id=body.class_cancellation_id,
                now=now,
                timezone=await studio_timezone(studio),
            )
        except PassLedgerError as error:
            await session.rollback()
            raise HTTPException(409, error.detail) from None
        await record_pass_balance_event(session, student_pass, now)
        await session.commit()
    return Response(status_code=status.HTTP_202_ACCEPTED)
