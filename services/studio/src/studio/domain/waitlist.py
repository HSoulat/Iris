"""Student-owned waitlist reads and withdrawal with atomic next-entry promotion."""

from __future__ import annotations

from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import and_, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from studio.domain.bookings import BookingError, expire_reservation, lock_class, promote_waiters
from studio.events.waitlist_events import record_waitlist_event
from studio.models import Booking, WaitlistEntry


async def queue_position(session: AsyncSession, entry: WaitlistEntry) -> int | None:
    """Return the 1-based queue position of a waiting entry, or None once offered/terminal.

    Position follows (rank, created_at, id), the same order as promotion.
    """
    if entry.status != "waiting":
        return None
    ahead = await session.scalar(
        select(func.count()).where(
            WaitlistEntry.class_session_id == entry.class_session_id,
            WaitlistEntry.status == "waiting",
            or_(
                WaitlistEntry.rank < entry.rank,
                and_(WaitlistEntry.rank == entry.rank, WaitlistEntry.created_at < entry.created_at),
                and_(
                    WaitlistEntry.rank == entry.rank,
                    WaitlistEntry.created_at == entry.created_at,
                    WaitlistEntry.id < entry.id,
                ),
            ),
        )
    )
    return int(ahead or 0) + 1


async def withdraw(
    session: AsyncSession,
    *,
    entry_id: UUID,
    student_id: UUID,
    now: datetime | None = None,
) -> WaitlistEntry:
    """Withdraw an owned entry; an offered reservation is released to the next waiter."""
    current_time = now or datetime.now(UTC)
    entry = await session.get(WaitlistEntry, entry_id)
    # Another student's entry is indistinguishable from a missing one.
    if entry is None or entry.student_user_id != student_id:
        raise BookingError("Waitlist entry not found", 404)
    item = await lock_class(session, entry.class_session_id)
    await session.refresh(entry)

    if entry.status == "withdrawn":
        return entry
    if entry.status not in ("waiting", "offered"):
        raise BookingError(f"Waitlist entry is {entry.status}")

    offered_booking = (
        await session.get(Booking, entry.offered_booking_id)
        if entry.status == "offered" and entry.offered_booking_id
        else None
    )
    entry.status = "withdrawn"
    entry.version += 1
    entry.updated_at = current_time
    await session.flush()
    if offered_booking is not None and offered_booking.status == "pending_payment":
        await expire_reservation(session, offered_booking, "waitlist_withdrawn", current_time)
    await record_waitlist_event(session, entry, "studio.waitlist.withdrawn", current_time)
    await promote_waiters(session, item, current_time)
    return entry
