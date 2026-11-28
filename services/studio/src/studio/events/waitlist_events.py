"""Outbox events for waitlist transitions; offers are private to the waiting student."""

from datetime import datetime
from uuid import uuid4

from sqlalchemy.ext.asyncio import AsyncSession

from studio.events.outbox import enqueue_event
from studio.models import WaitlistEntry

_CHANGE_CATEGORIES = {
    "studio.waitlist.joined": "joined",
    "studio.waitlist.offer.created": "offered",
    "studio.waitlist.offer.expired": "expired",
    "studio.waitlist.withdrawn": "withdrawn",
}


async def record_waitlist_event(
    session: AsyncSession, entry: WaitlistEntry, event_type: str, occurred_at: datetime
) -> None:
    """Enqueue a waitlist hint carrying only the opaque entry ID and routing fields."""
    category = _CHANGE_CATEGORIES.get(event_type)
    if category is None:
        raise ValueError(f"Unsupported waitlist event type: {event_type}")
    await enqueue_event(
        session,
        event_id=uuid4(),
        event_type=event_type,
        aggregate_type="waitlist_entry",
        aggregate_id=entry.id,
        aggregate_version=entry.version,
        occurred_at=occurred_at,
        data={
            "waitlistEntryId": str(entry.id),
            "changeCategory": category,
            "studentId": str(entry.student_user_id),
            "classId": str(entry.class_session_id),
        },
    )
