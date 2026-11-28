"""Apply an owned pass to a pending booking, and list the student's pass balances."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, HTTPException, Response, status
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from commerce.api.deps import IdempotencyKey, Session, Student, Studio, iso, parse_iso
from commerce.domain.pass_ledger import PassLedgerError, balance, consume, lock_pass, restore
from commerce.domain.vat import studio_timezone
from commerce.events.pass_events import record_pass_balance_event
from commerce.models import PassApplication, StudentPass
from commerce.studio_client import StudioClient, StudioUnavailable

router = APIRouter()


class ApplyPassInput(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    pass_id: Annotated[UUID, Field(alias="passId")]


@router.post(
    "/bookings/{booking_id}/apply-pass", operation_id="applyPassToBooking", tags=["Commerce"]
)
async def apply_pass_to_booking(
    booking_id: UUID,
    body: ApplyPassInput,
    principal: Student,
    session: Session,
    studio: Studio,
    response: Response,
    idempotency_key: IdempotencyKey,
) -> dict[str, Any]:
    """Consume one session, then ask Studio to confirm; 200 only after Studio acknowledges."""
    application = await session.scalar(
        select(PassApplication).where(
            PassApplication.student_user_id == principal.user_id,
            PassApplication.idempotency_key == idempotency_key,
        )
    )
    if application is not None and (
        application.booking_id != booking_id or application.student_pass_id != body.pass_id
    ):
        raise HTTPException(422, "Idempotency key was used for a different request")

    if application is None:
        try:
            quote = await studio.quote(booking_id)
        except StudioUnavailable:
            raise HTTPException(503, "Booking state is temporarily unavailable") from None
        if quote is None or quote.student_id != principal.user_id:
            raise HTTPException(404, "Booking not found")
        expires_at = parse_iso(quote.expires_at)
        now = datetime.now(UTC)
        if quote.status != "pending_payment" or expires_at is None or expires_at <= now:
            raise HTTPException(409, "Booking reservation is not pending or has expired")
        try:
            student_pass = await lock_pass(session, body.pass_id)
            if student_pass.student_user_id != principal.user_id:
                raise PassLedgerError("Pass not found", 404)
            application = PassApplication(
                booking_id=booking_id,
                student_pass_id=student_pass.id,
                student_user_id=principal.user_id,
                status="pending",
                idempotency_key=idempotency_key,
            )
            session.add(application)
            await session.flush()
            await consume(
                session,
                student_pass,
                booking_id=booking_id,
                idempotency_key=f"pass-application:{application.id}:consume",
                now=now,
                timezone=await studio_timezone(studio),
            )
            await record_pass_balance_event(session, student_pass, now)
            await session.commit()
        except PassLedgerError as error:
            await session.rollback()
            raise HTTPException(error.status_code, error.detail) from None
        except IntegrityError:
            await session.rollback()
            raise HTTPException(409, "A pass is already being applied to this booking") from None

    booking = await settle_pass_application(session, application, studio)
    if application.status in ("rejected", "restored"):
        raise HTTPException(409, "Booking reservation expired; the pass session was restored")
    if application.status == "pending":
        response.status_code = status.HTTP_202_ACCEPTED
    return booking


async def settle_pass_application(
    session: AsyncSession, application: PassApplication, studio: StudioClient
) -> dict[str, Any]:
    """Confirm with Studio; on rejection restore the consumed session exactly once."""
    pending_view = {
        "id": str(application.booking_id),
        "status": "pending_payment",
        "paymentStatus": None,
        "createdAt": iso(application.created_at),
        "expiresAt": None,
        "cancellationOutcome": None,
    }
    if application.status != "pending":
        return pending_view
    try:
        booking = await studio.confirm(
            application.booking_id,
            settlement_type="pass",
            reference=application.student_pass_id,
            idempotency_key=f"pass-application:{application.id}",
        )
    except StudioUnavailable:
        return pending_view
    if booking is not None:
        application.status = "confirmed"
        await session.commit()
        return booking
    student_pass = await lock_pass(session, application.student_pass_id)
    now = datetime.now(UTC)
    await restore(
        session,
        student_pass,
        booking_id=application.booking_id,
        idempotency_key=f"pass-application:{application.id}:restore",
        reason="reservation_expired",
        now=now,
        timezone=await studio_timezone(studio),
    )
    application.status = "restored"
    await record_pass_balance_event(session, student_pass, now)
    await session.commit()
    return pending_view


@router.get("/passes", operation_id="listMyPasses", tags=["Commerce"])
async def list_my_passes(principal: Student, session: Session) -> dict[str, Any]:
    """Return the caller's passes with ledger-derived remaining sessions."""
    passes = await session.scalars(
        select(StudentPass)
        .where(StudentPass.student_user_id == principal.user_id)
        .order_by(StudentPass.purchased_at.desc())
    )
    now = datetime.now(UTC)
    items = []
    for student_pass in passes:
        state = student_pass.status
        if state == "active" and parse_iso(iso(student_pass.expires_at)) <= now:
            state = "expired"
        items.append(
            {
                "id": str(student_pass.id),
                "remainingSessions": max(await balance(session, student_pass.id), 0),
                "status": state,
                "expiresAt": iso(student_pass.expires_at),
            }
        )
    return {"items": items}
