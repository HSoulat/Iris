"""Owner support actions (FR-055 to FR-058): retry a failed pass restoration, cancel a booking
for a student (optionally refunding anyway), move a waitlist entry, and offer a free place.

Owner only (professors and students get 403). Each action is audited in Identity first; if the
audit cannot be written the action fails with 503 and changes nothing.
"""

from __future__ import annotations

from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Depends, Header, HTTPException, Request
from iris_security.authorization import Principal
from pydantic import BaseModel, ConfigDict, Field

from studio.api.bookings import Session, booking_response, waitlist_response
from studio.domain.bookings import BookingError
from studio.domain.support_actions import (
    cancel_for_student,
    move_entry,
    offer_place,
    override_applies,
    retry_pass_restoration,
)
from studio.identity_directory import AuditUnavailable, IdentityAudit
from studio.observability import support_actions
from studio.security.teacher import Owner

router = APIRouter(tags=["Owner support"])
Reason = Annotated[str, Field(min_length=1, max_length=500)]


def get_audit(request: Request) -> IdentityAudit:
    """Identity's audit writer through the service's authenticated internal client."""
    return IdentityAudit(getattr(request.app.state, "identity_client", None))


Audit = Annotated[IdentityAudit, Depends(get_audit)]


class ReasonInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    reason: Reason


class CancelInput(ReasonInput):
    refundOverride: bool = False  # noqa: N815


class MoveInput(ReasonInput):
    position: Annotated[int, Field(ge=1)]


def _request_id(request: Request) -> str:
    return str(getattr(request.state, "request_id", "") or "unknown")


async def _audit_first(
    audit: IdentityAudit,
    principal: Principal,
    request: Request,
    events: list[tuple[str, dict[str, str | int]]],
    kind: str,
) -> None:
    try:
        for event_type, metadata in events:
            await audit.record_audit(
                event_type,
                actor_id=principal.user_id,
                request_id=_request_id(request),
                metadata=metadata,
            )
    except AuditUnavailable:
        support_actions.labels(kind=kind, outcome="audit_unavailable").inc()
        raise HTTPException(
            status_code=503, detail="The action could not be recorded; nothing was changed"
        ) from None


def _fail(error: BookingError, kind: str) -> HTTPException:
    support_actions.labels(kind=kind, outcome="rejected").inc()
    return HTTPException(status_code=error.status_code, detail=error.detail)


@router.post("/admin/pass-restorations/{restoration_id}/retry", operation_id="retryPassRestoration")
async def retry_restoration(
    restoration_id: UUID,
    body: ReasonInput,
    principal: Owner,
    session: Session,
    audit: Audit,
    request: Request,
) -> dict[str, Any]:
    """Send a failed pass restoration again with its original key (it never restores twice)."""
    await _audit_first(
        audit,
        principal,
        request,
        [("support.restoration_retried", {"settlement_request_id": str(restoration_id)})],
        "pass_restoration_retry",
    )
    try:
        settlement = await retry_pass_restoration(session, restoration_id)
        await session.commit()
    except BookingError as error:
        await session.rollback()
        raise _fail(error, "pass_restoration_retry") from None
    support_actions.labels(kind="pass_restoration_retry", outcome="done").inc()
    return {"id": str(settlement.id), "status": settlement.status}


@router.post("/admin/bookings/{booking_id}/cancel", operation_id="cancelBookingForStudent")
async def cancel_booking_for_student(
    booking_id: UUID,
    body: CancelInput,
    principal: Owner,
    session: Session,
    audit: Audit,
    request: Request,
    idempotency_key: Annotated[
        str | None, Header(alias="Idempotency-Key", min_length=16, max_length=128)
    ] = None,
) -> dict[str, Any]:
    """Cancel for a student under the 24-hour rule; "refund anyway" overrides it (FR-056)."""
    try:
        override = body.refundOverride and await override_applies(session, booking_id)
    except BookingError as error:
        raise _fail(error, "booking_cancel") from None
    events: list[tuple[str, dict[str, str | int]]] = [
        ("support.booking_cancelled", {"booking_id": str(booking_id)})
    ]
    if override:
        events.append(("support.refund_override", {"booking_id": str(booking_id)}))
    await _audit_first(audit, principal, request, events, "booking_cancel")
    try:
        booking = await cancel_for_student(
            session,
            booking_id,
            principal.user_id,
            body.reason,
            refund_override=override,
            idempotency_key=idempotency_key or f"owner-cancel:{booking_id}",
        )
        await session.commit()
    except BookingError as error:
        await session.rollback()
        raise _fail(error, "booking_cancel") from None
    support_actions.labels(kind="booking_cancel", outcome="done").inc()
    return booking_response(booking)


@router.post("/admin/waitlist-entries/{entry_id}/move", operation_id="moveWaitlistEntry")
async def move_waitlist_entry(
    entry_id: UUID,
    body: MoveInput,
    principal: Owner,
    session: Session,
    audit: Audit,
    request: Request,
) -> dict[str, Any]:
    """Put a waiting entry at a new queue position; nobody is removed (FR-057)."""
    await _audit_first(
        audit,
        principal,
        request,
        [("support.waitlist_moved", {"entry_id": str(entry_id), "position": body.position})],
        "waitlist_move",
    )
    try:
        entry = await move_entry(session, entry_id, body.position, principal.user_id, body.reason)
        await session.commit()
    except BookingError as error:
        await session.rollback()
        raise _fail(error, "waitlist_move") from None
    support_actions.labels(kind="waitlist_move", outcome="done").inc()
    return await waitlist_response(session, entry)


@router.post("/admin/waitlist-entries/{entry_id}/offer", operation_id="offerPlaceToWaitlistEntry")
async def offer_place_to_entry(
    entry_id: UUID,
    body: ReasonInput,
    principal: Owner,
    session: Session,
    audit: Audit,
    request: Request,
) -> dict[str, Any]:
    """Offer a free place to this entry now; the others keep their places (FR-057)."""
    await _audit_first(
        audit,
        principal,
        request,
        [("support.waitlist_offered", {"entry_id": str(entry_id)})],
        "waitlist_offer",
    )
    try:
        entry = await offer_place(session, entry_id, principal.user_id, body.reason)
        await session.commit()
    except BookingError as error:
        await session.rollback()
        raise _fail(error, "waitlist_offer") from None
    support_actions.labels(kind="waitlist_offer", outcome="done").inc()
    return await waitlist_response(session, entry)
