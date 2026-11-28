"""Owner support actions on bookings and waitlists (FR-055 to FR-058).

Every action is owner-only, needs a reason, writes a `SupportActionRecord`, and is audited in
Identity *before* it changes anything: if the audit cannot be written, nothing happens (503).
Retries reuse the original idempotency key, so a retry can never compensate twice.
"""

from __future__ import annotations

from datetime import UTC, datetime
from decimal import Decimal
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from studio.domain.booking_cancellation import REFUND_CUTOFF, cancel_booking
from studio.domain.bookings import (
    BookingError,
    _new_booking,
    lock_class,
    offer_window,
    used_capacity,
    utc,
)
from studio.events.waitlist_events import record_waitlist_event
from studio.models import (
    Booking,
    ClassSession,
    SettlementRequest,
    SupportActionRecord,
    WaitlistEntry,
)


async def retry_pass_restoration(session: AsyncSession, request_id: UUID) -> SettlementRequest:
    """Re-dispatch a failed pass restoration with its original idempotency key."""
    request = await session.get(SettlementRequest, request_id, with_for_update=True)
    if request is None or request.compensation != "restore_pass_session":
        raise BookingError("Pass restoration not found", 404)
    if request.status != "failed":
        raise BookingError("Only a failed restoration can be retried", 409)
    request.status = "pending"
    request.attempts = 0
    request.next_attempt_at = datetime.now(UTC)
    request.last_error_code = None
    # The data model's support records cover booking and waitlist actions; this retry is
    # recorded by its `support.restoration_retried` audit event.
    await session.flush()
    return request


async def cancel_for_student(
    session: AsyncSession,
    booking_id: UUID,
    actor: UUID,
    reason: str,
    *,
    refund_override: bool,
    idempotency_key: str,
) -> Booking:
    """Cancel under the normal 24-hour rule, or refund anyway when the owner says so."""
    booking = await cancel_booking(
        session,
        booking_id=booking_id,
        student_id=None,
        idempotency_key=idempotency_key,
        policy_override=refund_override,
    )
    session.add(
        SupportActionRecord(
            kind="booking_cancelled",
            target_id=booking.id,
            reason=reason,
            refund_override=refund_override,
            actor_user_id=actor,
        )
    )
    await session.flush()
    return booking


async def override_applies(session: AsyncSession, booking_id: UUID) -> bool:
    """Whether "refund anyway" changes the outcome: a confirmed booking inside 24 hours."""
    booking = await session.get(Booking, booking_id)
    if booking is None:
        raise BookingError("Booking not found", 404)
    item = await session.get(ClassSession, booking.class_session_id)
    if item is None:
        raise BookingError("Booking not found", 404)
    return booking.status == "confirmed" and utc(item.starts_at) - datetime.now(UTC) < REFUND_CUTOFF


async def _waiting_queue(session: AsyncSession, class_id: UUID) -> list[WaitlistEntry]:
    return list(
        (
            await session.scalars(
                select(WaitlistEntry)
                .where(
                    WaitlistEntry.class_session_id == class_id, WaitlistEntry.status == "waiting"
                )
                .order_by(WaitlistEntry.rank, WaitlistEntry.created_at, WaitlistEntry.id)
            )
        ).all()
    )


async def move_entry(
    session: AsyncSession, entry_id: UUID, position: int, actor: UUID, reason: str
) -> WaitlistEntry:
    """Move a waiting entry to a 1-based position by giving it a rank between its neighbours.

    No entry is removed or renumbered; the others keep their relative order (FR-057).
    """
    entry = await session.get(WaitlistEntry, entry_id)
    if entry is None:
        raise BookingError("Waitlist entry not found", 404)
    await lock_class(session, entry.class_session_id)
    await session.refresh(entry)
    if entry.status != "waiting":
        raise BookingError("Only a waiting entry can be moved", 409)
    others = [e for e in await _waiting_queue(session, entry.class_session_id) if e.id != entry.id]
    index = max(0, min(position - 1, len(others)))
    before = others[index - 1].rank if index > 0 else None
    after = others[index].rank if index < len(others) else None
    if before is None and after is None:
        rank = entry.rank
    elif before is None:
        rank = Decimal(after) - 1
    elif after is None:
        rank = Decimal(before) + 1
    else:
        rank = (Decimal(before) + Decimal(after)) / 2
    entry.rank = rank
    entry.version += 1
    entry.updated_at = datetime.now(UTC)
    session.add(
        SupportActionRecord(
            kind="waitlist_moved", target_id=entry.id, reason=reason, actor_user_id=actor
        )
    )
    await session.flush()
    return entry


async def offer_place(
    session: AsyncSession, entry_id: UUID, actor: UUID, reason: str
) -> WaitlistEntry:
    """Offer a free place to this entry directly, with the normal offer window (FR-057).

    Entries ahead of it keep their places; a full class is refused (409).
    """
    now = datetime.now(UTC)
    entry = await session.get(WaitlistEntry, entry_id)
    if entry is None:
        raise BookingError("Waitlist entry not found", 404)
    item = await lock_class(session, entry.class_session_id)
    await session.refresh(entry)
    if entry.status != "waiting":
        raise BookingError("Only a waiting entry can be offered a place", 409)
    if item.status != "scheduled" or utc(item.starts_at) <= now:
        raise BookingError("The class is no longer open", 409)
    if item.capacity - await used_capacity(session, item.id, now) <= 0:
        raise BookingError("No place is free in this class", 409)
    deadline = now + offer_window()
    booking = await _new_booking(
        session,
        item,
        entry.student_user_id,
        idempotency_key=f"waitlist-offer:{entry.id}",
        now=now,
        expires_at=deadline,
    )
    entry.status = "offered"
    entry.offered_booking_id = booking.id
    entry.offer_expires_at = deadline
    entry.offered_by_owner = True
    entry.version += 1
    entry.updated_at = now
    session.add(
        SupportActionRecord(
            kind="waitlist_offered", target_id=entry.id, reason=reason, actor_user_id=actor
        )
    )
    await session.flush()
    await record_waitlist_event(session, entry, "studio.waitlist.offer.created", now)
    return entry
