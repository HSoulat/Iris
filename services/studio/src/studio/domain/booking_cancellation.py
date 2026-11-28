"""Student booking cancellation with the 24-hour refund/pass-restoration cutoff."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from studio.domain.bookings import BookingError, lock_class, promote_waiters, utc
from studio.events.booking_events import record_booking_event
from studio.models import Booking, SettlementRequest

REFUND_CUTOFF = timedelta(hours=24)


def compensation_for(booking: Booking, *, eligible: bool) -> str:
    """Map a booking's settlement to the compensation Commerce must perform."""
    if not eligible or booking.status != "confirmed":
        return "none"
    if booking.settlement_type == "payment":
        return "refund_payment"
    if booking.settlement_type == "pass":
        return "restore_pass_session"
    return "none"


async def cancel_booking(
    session: AsyncSession,
    *,
    booking_id: UUID,
    student_id: UUID | None,
    idempotency_key: str,
    policy_override: bool = False,
    now: datetime | None = None,
) -> Booking:
    """Cancel a booking before class start and request compensation exactly once.

    ``student_id`` is the owning student; ``None`` means the owner acts on their behalf
    (FR-056). ``policy_override`` ("refund anyway") compensates even inside 24 hours.
    """
    current_time = now or datetime.now(UTC)
    booking = await session.get(Booking, booking_id)
    if booking is None or (student_id is not None and booking.student_user_id != student_id):
        raise BookingError("Booking not found", 404)
    item = await lock_class(session, booking.class_session_id)
    await session.refresh(booking)

    if booking.status == "cancelled":
        return booking
    if booking.status not in ("pending_payment", "confirmed"):
        raise BookingError(f"Booking is {booking.status}")
    starts_at = utc(item.starts_at)
    if current_time >= starts_at:
        raise BookingError("Bookings cannot be cancelled after the class starts")

    in_time = starts_at - current_time >= REFUND_CUTOFF
    eligible = in_time or policy_override
    compensation = compensation_for(booking, eligible=eligible)
    was_confirmed = booking.status == "confirmed"

    booking.status = "cancelled"
    booking.cancelled_at = current_time
    booking.cancel_reason = "student_cancellation"
    booking.cancel_idempotency_key = idempotency_key
    booking.expires_at = None
    booking.cancellation_outcome = _outcome(compensation, was_confirmed, eligible, booking)
    booking.version += 1
    booking.updated_at = current_time

    if compensation != "none":
        session.add(
            SettlementRequest(
                booking_id=booking.id,
                reason="student_cancellation",
                compensation=compensation,
                idempotency_key=f"booking-cancel:{booking.id}",
                status="pending",
                attempts=0,
                next_attempt_at=current_time,
                policy_override=policy_override and not in_time,
            )
        )
    await session.flush()
    await record_booking_event(session, booking, "studio.booking.cancelled", current_time)
    await promote_waiters(session, item, current_time)
    return booking


def _outcome(compensation: str, was_confirmed: bool, eligible: bool, booking: Booking) -> str:
    if not was_confirmed:
        return "reservation_released"
    if compensation == "refund_payment":
        return "refund_requested"
    if compensation == "restore_pass_session":
        return "pass_session_restore_requested"
    if booking.settlement_type == "free":
        return "no_charge"
    return "no_refund_within_24_hours" if not eligible else "no_charge"
