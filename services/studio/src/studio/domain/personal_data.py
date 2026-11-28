"""One student's studio data for the export and the account-deletion erase step (FR-059, FR-060).

Erasing cancels upcoming bookings through the normal cancellation path (same refund rule),
withdraws waitlist entries, and replaces the student reference on every remaining booking and
waitlist row with one random tombstone UUID, so history and attendance counts survive without a
person attached. Running it again finds nothing left to change.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from studio.domain.booking_cancellation import cancel_booking
from studio.domain.waitlist import withdraw
from studio.models import AttendanceRecord, Booking, ClassSession, WaitlistEntry


def _iso(value: datetime | None) -> str | None:
    return value.isoformat() if value is not None else None


async def personal_data_slice(session: AsyncSession, user_id: UUID) -> dict[str, Any]:
    """Bookings, waitlist entries, and attendance outcomes of one student."""
    bookings = list(
        await session.scalars(
            select(Booking)
            .where(Booking.student_user_id == user_id)
            .order_by(Booking.created_at, Booking.id)
        )
    )
    entries = list(
        await session.scalars(
            select(WaitlistEntry)
            .where(WaitlistEntry.student_user_id == user_id)
            .order_by(WaitlistEntry.created_at, WaitlistEntry.id)
        )
    )
    attendance = list(
        await session.scalars(
            select(AttendanceRecord)
            .join(Booking, Booking.id == AttendanceRecord.booking_id)
            .where(Booking.student_user_id == user_id)
            .order_by(AttendanceRecord.recorded_at, AttendanceRecord.id)
        )
    )
    return {
        "bookings": [
            {
                "id": str(item.id),
                "classId": str(item.class_session_id),
                "status": item.status,
                "priceMinor": item.price_minor,
                "currency": item.currency,
                "settlementType": item.settlement_type,
                "createdAt": _iso(item.created_at),
                "cancelledAt": _iso(item.cancelled_at),
            }
            for item in bookings
        ],
        "waitlistEntries": [
            {
                "id": str(item.id),
                "classId": str(item.class_session_id),
                "status": item.status,
                "createdAt": _iso(item.created_at),
            }
            for item in entries
        ],
        "attendance": [
            {
                "bookingId": str(item.booking_id),
                "status": item.status,
                "recordedAt": _iso(item.recorded_at),
            }
            for item in attendance
        ],
    }


async def erase_student(session: AsyncSession, user_id: UUID, now: datetime | None = None) -> None:
    """Cancel upcoming bookings, withdraw waitlist entries, and tombstone the rest."""
    current_time = now or datetime.now(UTC)
    upcoming = await session.scalars(
        select(Booking)
        .join(ClassSession, ClassSession.id == Booking.class_session_id)
        .where(
            Booking.student_user_id == user_id,
            Booking.status.in_(("pending_payment", "confirmed")),
            ClassSession.starts_at > current_time,
        )
    )
    for booking in list(upcoming):
        await cancel_booking(
            session,
            booking_id=booking.id,
            student_id=user_id,
            idempotency_key=f"account-deletion:{booking.id}",
            now=current_time,
        )
    waiting = await session.scalars(
        select(WaitlistEntry).where(
            WaitlistEntry.student_user_id == user_id,
            WaitlistEntry.status.in_(("waiting", "offered")),
        )
    )
    for entry in list(waiting):
        await withdraw(session, entry_id=entry.id, student_id=user_id, now=current_time)

    tombstone = uuid4()
    await session.execute(
        update(Booking).where(Booking.student_user_id == user_id).values(student_user_id=tombstone)
    )
    await session.execute(
        update(WaitlistEntry)
        .where(WaitlistEntry.student_user_id == user_id)
        .values(student_user_id=tombstone)
    )
