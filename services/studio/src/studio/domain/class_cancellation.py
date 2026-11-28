"""Teacher-initiated class cancellation with cutoff-free refunds and pass restoration."""

from __future__ import annotations

from datetime import UTC, datetime
from uuid import UUID, uuid4

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from studio.domain.booking_cancellation import compensation_for
from studio.domain.bookings import BookingError, lock_class, utc
from studio.events.booking_events import record_booking_event
from studio.events.outbox import enqueue_event
from studio.events.waitlist_events import record_waitlist_event
from studio.models import Booking, ClassCancellation, SettlementRequest, WaitlistEntry


async def cancel_class(
    session: AsyncSession,
    *,
    class_id: UUID,
    initiator_id: UUID,
    reason: str,
    idempotency_key: str,
    now: datetime | None = None,
) -> ClassCancellation:
    """Cancel once; every confirmed paid/pass booking gets compensation regardless of cutoff."""
    current_time = now or datetime.now(UTC)
    item = await lock_class(session, class_id)
    existing = await session.scalar(
        select(ClassCancellation).where(ClassCancellation.class_session_id == class_id)
    )
    if existing is not None:
        return existing
    if item.status != "scheduled":
        raise BookingError(f"Class is {item.status}")
    if utc(item.ends_at) <= current_time:
        raise BookingError("A class that has ended cannot be cancelled")

    cancellation = ClassCancellation(
        class_session_id=class_id,
        initiated_by_user_id=initiator_id,
        reason=reason.strip()[:500],
        status="processing",
        idempotency_key=idempotency_key,
    )
    session.add(cancellation)
    await session.flush()

    bookings = await session.scalars(
        select(Booking).where(
            Booking.class_session_id == class_id,
            Booking.status.in_(("pending_payment", "confirmed")),
        )
    )
    affected = refunds = restores = 0
    for booking in list(bookings):
        affected += 1
        compensation = compensation_for(booking, eligible=True)
        booking.status = "cancelled"
        booking.cancelled_at = current_time
        booking.cancel_reason = "class_cancellation"
        booking.expires_at = None
        booking.cancellation_outcome = {
            "refund_payment": "refund_requested",
            "restore_pass_session": "pass_session_restore_requested",
        }.get(compensation, "class_cancelled")
        booking.version += 1
        if compensation != "none":
            refunds += compensation == "refund_payment"
            restores += compensation == "restore_pass_session"
            session.add(
                SettlementRequest(
                    booking_id=booking.id,
                    class_cancellation_id=cancellation.id,
                    reason="class_cancellation",
                    compensation=compensation,
                    idempotency_key=f"class-cancel:{cancellation.id}:{booking.id}",
                    status="pending",
                    attempts=0,
                    next_attempt_at=current_time,
                )
            )
        await session.flush()
        await record_booking_event(session, booking, "studio.booking.cancelled", current_time)

    entries = await session.scalars(
        select(WaitlistEntry).where(
            WaitlistEntry.class_session_id == class_id,
            WaitlistEntry.status.in_(("waiting", "offered")),
        )
    )
    for entry in list(entries):
        entry.status = "expired"
        entry.version += 1
        await session.flush()
        await record_waitlist_event(session, entry, "studio.waitlist.offer.expired", current_time)

    cancellation.affected_booking_count = affected
    cancellation.refund_count = refunds
    cancellation.pass_restoration_count = restores
    if refunds + restores == 0:
        cancellation.status = "completed"
    item.status = "cancelled"
    item.version += 1
    await session.flush()
    await enqueue_event(
        session,
        event_id=uuid4(),
        event_type="studio.class.cancelled",
        aggregate_type="class",
        aggregate_id=item.id,
        aggregate_version=item.version,
        occurred_at=current_time,
        data={"classId": str(item.id), "teacherId": str(item.teacher_user_id)},
    )
    return cancellation


async def refresh_cancellation_progress(session: AsyncSession) -> int:
    """Complete workflows whose settlements were all accepted; surface any failure."""
    processing = await session.scalars(
        select(ClassCancellation).where(ClassCancellation.status == "processing")
    )
    changed = 0
    for cancellation in list(processing):
        statuses = set(
            await session.scalars(
                select(SettlementRequest.status).where(
                    SettlementRequest.class_cancellation_id == cancellation.id
                )
            )
        )
        if "failed" in statuses:
            cancellation.status = "failed"
            cancellation.last_error = "settlement_failed"
        elif statuses <= {"accepted"}:
            cancellation.status = "completed"
        else:
            continue
        changed += 1
    await session.commit()
    return changed
