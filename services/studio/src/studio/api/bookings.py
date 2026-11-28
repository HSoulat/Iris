"""Student booking routes and Commerce-only settlement operations."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Response, status
from iris_security.authorization import Action, Principal, ResourceScope, Role, is_authorized
from iris_security.http import require_principal, require_service
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import and_, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from studio.api.errors import PlanningProblem
from studio.api.public_catalog import _decode_cursor, _encode_cursor, _iso, _parse_cursor_datetime
from studio.db import get_session
from studio.domain.booking_cancellation import cancel_booking
from studio.domain.bookings import BookingError, confirm_booking, create_booking, expire_booking
from studio.domain.locations import location_names
from studio.domain.presentation import localized
from studio.domain.waitlist import queue_position
from studio.models import Booking, ClassSession, WaitlistEntry

router = APIRouter()
# Internal operations are served at the service root, outside the public /api/v1 tree.
internal_router = APIRouter()
IdempotencyKey = Annotated[str, Header(alias="Idempotency-Key", min_length=16, max_length=128)]


def require_student(principal: Annotated[Principal, Depends(require_principal)]) -> Principal:
    """Bookings are student-owned resources; other roles are denied by default."""
    if Role.STUDENT not in principal.roles:
        raise HTTPException(status_code=403, detail="A student account is required")
    return principal


Student = Annotated[Principal, Depends(require_student)]
Session = Annotated[AsyncSession, Depends(get_session)]


@router.post(
    "/classes/{class_id}/bookings",
    operation_id="createBooking",
    status_code=status.HTTP_201_CREATED,
    tags=["Classes and bookings"],
)
async def create_class_booking(
    class_id: UUID,
    principal: Student,
    session: Session,
    response: Response,
    idempotency_key: IdempotencyKey,
) -> dict[str, Any]:
    """Reserve a place (201) or join the FIFO waitlist when the class is full (202)."""
    try:
        outcome = await create_booking(
            session,
            class_id=class_id,
            student_id=principal.user_id,
            idempotency_key=idempotency_key,
        )
        await session.commit()
    except BookingError as error:
        await session.rollback()
        if error.code is not None:
            raise PlanningProblem(error.status_code, error.code, None, error.detail) from None
        raise HTTPException(status_code=error.status_code, detail=error.detail) from None
    except IntegrityError:
        await session.rollback()
        raise HTTPException(
            status_code=409, detail="You already have an active booking for this class"
        ) from None
    if outcome.waitlist_entry is not None:
        response.status_code = status.HTTP_202_ACCEPTED
        return await waitlist_response(session, outcome.waitlist_entry)
    return booking_response(outcome.booking)


@router.get("/bookings", operation_id="listMyBookings", tags=["Classes and bookings"])
async def list_my_bookings(
    principal: Student,
    session: Session,
    cursor: Annotated[str | None, Query(max_length=512)] = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 25,
) -> dict[str, Any]:
    """List only the caller's bookings, newest first."""
    statement = select(Booking).where(Booking.student_user_id == principal.user_id)
    if cursor:
        created_at, booking_id = _decode_cursor(cursor, _parse_cursor_datetime, UUID)
        statement = statement.where(
            or_(
                Booking.created_at < created_at,
                and_(Booking.created_at == created_at, Booking.id < booking_id),
            )
        )
    rows = list(
        (
            await session.scalars(
                statement.order_by(Booking.created_at.desc(), Booking.id.desc()).limit(limit + 1)
            )
        ).all()
    )
    visible = rows[:limit]
    next_cursor = (
        _encode_cursor(_iso(visible[-1].created_at), str(visible[-1].id))
        if len(rows) > limit
        else None
    )
    return {
        "items": [booking_response(item) for item in visible],
        "page": {"nextCursor": next_cursor},
    }


@router.get("/bookings/{booking_id}", operation_id="getMyBooking", tags=["Classes and bookings"])
async def get_my_booking(booking_id: UUID, principal: Student, session: Session) -> dict[str, Any]:
    """Return one owned booking; another student's booking is reported as not found."""
    booking = await session.get(Booking, booking_id)
    if booking is None or not is_authorized(
        principal, Action.MANAGE_OWN_BOOKING, ResourceScope(owner_user_id=booking.student_user_id)
    ):
        raise HTTPException(status_code=404, detail="Booking not found")
    return booking_response(booking)


@router.get(
    "/bookings/{booking_id}/calendar.ics",
    operation_id="getBookingCalendarEntry",
    tags=["Classes and bookings"],
    response_class=Response,
)
async def get_booking_calendar_entry(
    booking_id: UUID,
    principal: Student,
    session: Session,
    lang: Annotated[Literal["fr", "en"], Query()] = "fr",
) -> Response:
    """One RFC 5545 event for an upcoming active booking the caller owns (research §8).

    The title follows ``lang`` (the student's interface language), English falling back to
    French. Another student's, cancelled, or past booking is reported as not found.
    """
    booking = await session.get(Booking, booking_id)
    if booking is None or not is_authorized(
        principal, Action.MANAGE_OWN_BOOKING, ResourceScope(owner_user_id=booking.student_user_id)
    ):
        raise HTTPException(status_code=404, detail="Booking not found")
    item = await session.get(ClassSession, booking.class_session_id)
    if (
        item is None
        or booking.status not in ("confirmed", "pending_payment")
        or item.status != "scheduled"
        or _as_utc(item.starts_at) <= datetime.now(UTC)
    ):
        raise HTTPException(status_code=404, detail="No calendar entry for this booking")
    title = item.title_en if lang == "en" and item.title_en else item.title
    location = (await location_names(session, [item.location_id])).get(item.location_id, "")
    return Response(
        content=calendar_entry(
            uid=f"booking-{booking.id}@iris",
            title=title,
            location=location,
            starts_at=_as_utc(item.starts_at),
            ends_at=_as_utc(item.ends_at),
            stamp=datetime.now(UTC),
        ),
        media_type="text/calendar; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="iris-{booking.id}.ics"'},
    )


def _as_utc(value: datetime) -> datetime:
    return value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)


def _ics_text(value: str) -> str:
    """Escape a TEXT value (RFC 5545 §3.3.11)."""
    return (
        value.replace("\\", "\\\\")
        .replace(";", "\\;")
        .replace(",", "\\,")
        .replace("\r\n", "\\n")
        .replace("\n", "\\n")
    )


def _ics_time(value: datetime) -> str:
    return value.astimezone(UTC).strftime("%Y%m%dT%H%M%SZ")


def _fold(line: str) -> str:
    """Fold content lines longer than 75 octets (RFC 5545 §3.1)."""
    encoded = line.encode("utf-8")
    if len(encoded) <= 75:
        return line
    parts, current = [], b""
    for char in line:
        piece = char.encode("utf-8")
        if len(current) + len(piece) > (75 if not parts else 74):
            parts.append(current.decode("utf-8"))
            current = b""
        current += piece
    parts.append(current.decode("utf-8"))
    return "\r\n ".join(parts)


def calendar_entry(
    *,
    uid: str,
    title: str,
    location: str,
    starts_at: datetime,
    ends_at: datetime,
    stamp: datetime,
) -> str:
    """Render a VCALENDAR with one VEVENT; times are UTC so any calendar shows local time."""
    lines = [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "PRODID:-//Iris//Studio//FR",
        "CALSCALE:GREGORIAN",
        "METHOD:PUBLISH",
        "BEGIN:VEVENT",
        f"UID:{uid}",
        f"DTSTAMP:{_ics_time(stamp)}",
        f"DTSTART:{_ics_time(starts_at)}",
        f"DTEND:{_ics_time(ends_at)}",
        f"SUMMARY:{_ics_text(title)}",
    ]
    if location:
        lines.append(f"LOCATION:{_ics_text(location)}")
    lines += ["END:VEVENT", "END:VCALENDAR"]
    return "".join(f"{_fold(line)}\r\n" for line in lines)


@router.post(
    "/bookings/{booking_id}/cancel",
    operation_id="cancelBooking",
    tags=["Classes and bookings"],
)
async def cancel_my_booking(
    booking_id: UUID,
    principal: Student,
    session: Session,
    idempotency_key: IdempotencyKey,
) -> dict[str, Any]:
    """Cancel before class start; refunds/pass restores apply only at least 24h ahead."""
    try:
        booking = await cancel_booking(
            session,
            booking_id=booking_id,
            student_id=principal.user_id,
            idempotency_key=idempotency_key,
        )
        await session.commit()
    except BookingError as error:
        await session.rollback()
        raise HTTPException(status_code=error.status_code, detail=error.detail) from None
    return booking_response(booking)


class ConfirmInput(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    idempotency_key: Annotated[str, Field(alias="idempotencyKey", min_length=1, max_length=128)]
    settlement_type: Annotated[str, Field(alias="settlementType", pattern="^(payment|pass)$")]
    settlement_reference: Annotated[UUID, Field(alias="settlementReference")]


class ExpireInput(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    idempotency_key: Annotated[str, Field(alias="idempotencyKey", min_length=1, max_length=128)]
    reason: Annotated[
        str, Field(pattern="^(payment_failed|payment_cancelled|reservation_expired)$")
    ]


@internal_router.post(
    "/internal/v1/studio/bookings/{booking_id}/confirm",
    operation_id="confirmBookingFromCommerce",
    tags=["Internal services"],
    dependencies=[Depends(require_service("commerce", operation="studio.bookings.confirm"))],
)
async def confirm_from_commerce(
    booking_id: UUID, body: ConfirmInput, session: Session
) -> dict[str, Any]:
    """Confirm only a still-pending, unexpired reservation; otherwise 409."""
    try:
        booking = await confirm_booking(
            session,
            booking_id=booking_id,
            settlement_type=body.settlement_type,
            settlement_reference=body.settlement_reference,
            idempotency_key=body.idempotency_key,
        )
        await session.commit()
    except BookingError as error:
        # Commit lazy expiry/promotion performed before the rejection.
        await session.commit()
        raise HTTPException(status_code=error.status_code, detail=error.detail) from None
    return booking_response(booking)


@internal_router.post(
    "/internal/v1/studio/bookings/{booking_id}/expire",
    operation_id="expirePendingBooking",
    tags=["Internal services"],
    dependencies=[Depends(require_service("commerce", operation="studio.bookings.expire"))],
)
async def expire_from_commerce(
    booking_id: UUID, body: ExpireInput, session: Session
) -> dict[str, Any]:
    """Release a pending reservation idempotently and offer it to the next waiter."""
    try:
        booking = await expire_booking(session, booking_id=booking_id, reason=body.reason)
        await session.commit()
    except BookingError as error:
        await session.rollback()
        raise HTTPException(status_code=error.status_code, detail=error.detail) from None
    return booking_response(booking)


@internal_router.post(
    "/internal/v1/studio/bookings/{booking_id}/settlement-quote",
    operation_id="getBookingSettlementQuote",
    tags=["Internal services"],
    dependencies=[Depends(require_service("commerce", operation="studio.bookings.read"))],
)
async def booking_settlement_quote(booking_id: UUID, session: Session) -> dict[str, Any]:
    """Authoritative owner, state, price, and class title and start for Commerce checkouts.

    Commerce snapshots ``classTitle`` and ``classStartsAt`` onto the payment so finance reports
    never ask Studio again (research §21).
    """
    booking = await session.get(Booking, booking_id)
    if booking is None:
        raise HTTPException(status_code=404, detail="Booking not found")
    item = await session.get(ClassSession, booking.class_session_id)
    return {
        "bookingId": str(booking.id),
        "studentId": str(booking.student_user_id),
        "classId": str(booking.class_session_id),
        "status": booking.status,
        "priceMinor": booking.price_minor,
        "currency": booking.currency,
        "expiresAt": _iso(booking.expires_at) if booking.expires_at else None,
        "classStartsAt": _iso(item.starts_at) if item else None,
        "classTitle": localized(item.title, item.title_en) if item else None,
        "settlementType": booking.settlement_type,
    }


def booking_response(booking: Booking | None) -> dict[str, Any]:
    """Serialize the student-visible Booking contract shape."""
    assert booking is not None
    return {
        "id": str(booking.id),
        "classId": str(booking.class_session_id),
        "status": _visible_status(booking),
        "paymentStatus": _payment_status(booking),
        "createdAt": _iso(booking.created_at),
        "expiresAt": _iso(booking.expires_at) if booking.expires_at else None,
        "cancellationOutcome": booking.cancellation_outcome,
    }


async def waitlist_response(session: AsyncSession, entry: WaitlistEntry) -> dict[str, Any]:
    """Serialize the WaitlistEntry contract shape with a live FIFO position."""
    return {
        "id": str(entry.id),
        "classId": str(entry.class_session_id),
        "status": entry.status,
        "queuePosition": await queue_position(session, entry),
        "offeredBookingId": str(entry.offered_booking_id) if entry.offered_booking_id else None,
        "offerExpiresAt": _iso(entry.offer_expires_at) if entry.offer_expires_at else None,
        "createdAt": _iso(entry.created_at),
    }


def _visible_status(booking: Booking) -> str:
    # A reservation past its deadline is reported as expired before the sweep runs.
    if (
        booking.status == "pending_payment"
        and booking.expires_at is not None
        and _aware(booking.expires_at) <= datetime.now(UTC)
    ):
        return "expired"
    return booking.status


def _payment_status(booking: Booking) -> str | None:
    if booking.price_minor == 0 or booking.settlement_type in ("free", "pass"):
        return None
    if booking.status == "pending_payment":
        return "pending"
    if booking.settlement_type == "payment":
        return "refunded" if booking.cancellation_outcome == "refund_requested" else "confirmed"
    return None


def _aware(value: datetime) -> datetime:
    return value.replace(tzinfo=UTC) if value.tzinfo is None else value
