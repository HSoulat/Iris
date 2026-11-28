"""Outbox events for booking transitions with only contract-approved routing fields."""

from datetime import datetime
from uuid import uuid4

from sqlalchemy.ext.asyncio import AsyncSession

from studio.events.outbox import enqueue_event
from studio.models import Booking, ClassSession

BOOKING_EVENT_TYPES = frozenset(
    {
        "studio.booking.pending",
        "studio.booking.confirmed",
        "studio.booking.cancelled",
        "studio.booking.expired",
        "studio.booking.class_changed",
    }
)


async def record_booking_event(
    session: AsyncSession,
    booking: Booking,
    event_type: str,
    occurred_at: datetime,
    *,
    change_categories: list[str] | None = None,
) -> None:
    """Enqueue a booking hint in the caller's transaction; no names, emails, or payments."""
    if event_type not in BOOKING_EVENT_TYPES:
        raise ValueError(f"Unsupported booking event type: {event_type}")
    item = await session.get(ClassSession, booking.class_session_id)
    await enqueue_event(
        session,
        event_id=uuid4(),
        event_type=event_type,
        aggregate_type="booking",
        aggregate_id=booking.id,
        aggregate_version=booking.version,
        occurred_at=occurred_at,
        data={
            "studentId": str(booking.student_user_id),
            "classId": str(booking.class_session_id),
            "teacherId": str(item.teacher_user_id) if item else None,
            **({"changeCategories": change_categories} if change_categories else {}),
        },
    )
