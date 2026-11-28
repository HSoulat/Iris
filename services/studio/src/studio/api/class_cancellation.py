"""Acknowledged class cancellation and its owner/assigned-teacher status read."""

from __future__ import annotations

from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, HTTPException, status
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select

from studio.api.bookings import IdempotencyKey, Session
from studio.api.rosters import _class_for
from studio.domain.bookings import BookingError
from studio.domain.class_cancellation import cancel_class
from studio.models import ClassCancellation
from studio.security.teacher import Teacher

router = APIRouter(tags=["Classes and bookings"])


class CancelClassInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    acknowledgeAffectedStudents: Literal[True]  # noqa: N815
    reason: Annotated[str, Field(min_length=1, max_length=500)]


@router.post(
    "/classes/{class_id}/cancel",
    operation_id="cancelClass",
    status_code=status.HTTP_202_ACCEPTED,
)
async def cancel_admin_class(
    class_id: UUID,
    body: CancelClassInput,
    principal: Teacher,
    session: Session,
    idempotency_key: IdempotencyKey,
) -> dict[str, Any]:
    """Cancel the class; refunds and pass restoration proceed asynchronously."""
    await _class_for(session, principal, class_id, roster=False)
    try:
        cancellation = await cancel_class(
            session,
            class_id=class_id,
            initiator_id=principal.user_id,
            reason=body.reason,
            idempotency_key=idempotency_key,
        )
        await session.commit()
    except BookingError as error:
        await session.rollback()
        raise HTTPException(error.status_code, error.detail) from None
    return cancellation_response(cancellation)


@router.get("/classes/{class_id}/cancellation", operation_id="getClassCancellationStatus")
async def get_cancellation_status(
    class_id: UUID, principal: Teacher, session: Session
) -> dict[str, Any]:
    """Aggregate counts only; no other student's financial details."""
    await _class_for(session, principal, class_id, roster=False)
    cancellation = await session.scalar(
        select(ClassCancellation).where(ClassCancellation.class_session_id == class_id)
    )
    if cancellation is None:
        raise HTTPException(404, "This class has not been cancelled")
    return cancellation_response(cancellation)


def cancellation_response(cancellation: ClassCancellation) -> dict[str, Any]:
    return {
        "classId": str(cancellation.class_session_id),
        "status": cancellation.status,
        "affectedBookingCount": cancellation.affected_booking_count,
        "refundCount": cancellation.refund_count,
        "passRestorationCount": cancellation.pass_restoration_count,
    }
