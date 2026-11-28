"""Capacity-locked booking reservations, settlement transitions, and expiry.

Every mutation locks the class row first, expires overdue reservations, and promotes FIFO
waiters before admitting a new request, so confirmed bookings plus unexpired pending
reservations never exceed capacity and existing waiters always take an opened place first.
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from studio.events.booking_events import record_booking_event
from studio.events.waitlist_events import record_waitlist_event
from studio.models import Booking, ClassSession, Studio, WaitlistEntry

CAPACITY_STATUSES = ("pending_payment", "confirmed", "attended", "absent")


class BookingError(Exception):
    """A domain rule rejected the request; ``status_code`` maps it to the API."""

    status_code = 409

    def __init__(
        self, detail: str, status_code: int | None = None, code: str | None = None
    ) -> None:
        super().__init__(detail)
        self.detail = detail
        self.code = code
        if status_code is not None:
            self.status_code = status_code


def offer_window() -> timedelta:
    """Waitlist offer and pending reservation window; 10 minutes unless configured."""
    minutes = int(os.environ.get("STUDIO_RESERVATION_MINUTES", "10"))
    if minutes < 1:
        raise ValueError("STUDIO_RESERVATION_MINUTES must be positive")
    return timedelta(minutes=minutes)


@dataclass(frozen=True, slots=True)
class BookingOutcome:
    """Result of a booking request: a booking (201) or a waitlist entry (202)."""

    booking: Booking | None = None
    waitlist_entry: WaitlistEntry | None = None


def utc(value: datetime) -> datetime:
    """Normalize naive SQLite timestamps and aware values to UTC."""
    return value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)


async def lock_class(session: AsyncSession, class_id: UUID) -> ClassSession:
    """Load a class under a row lock; the lock serializes all capacity decisions."""
    item = await session.scalar(
        select(ClassSession).where(ClassSession.id == class_id).with_for_update()
    )
    if item is None:
        raise BookingError("Class not found", 404)
    return item


async def used_capacity(session: AsyncSession, class_id: UUID, now: datetime) -> int:
    """Count confirmed/attended bookings plus unexpired pending reservations."""
    bookings = await session.scalars(
        select(Booking).where(
            Booking.class_session_id == class_id, Booking.status.in_(CAPACITY_STATUSES)
        )
    )
    return sum(
        1
        for booking in bookings
        if booking.status != "pending_payment"
        or (booking.expires_at is not None and utc(booking.expires_at) > now)
    )


async def capacity_counts(
    session: AsyncSession, class_ids: list[UUID], now: datetime
) -> dict[UUID, int]:
    """Return used capacity for several classes in one query (public projections)."""
    if not class_ids:
        return {}
    rows = await session.execute(
        select(Booking.class_session_id, func.count())
        .where(
            Booking.class_session_id.in_(class_ids),
            (Booking.status.in_(("confirmed", "attended", "absent")))
            | ((Booking.status == "pending_payment") & (Booking.expires_at > now)),
        )
        .group_by(Booking.class_session_id)
    )
    return {class_id: count for class_id, count in rows.all()}


async def expire_overdue(session: AsyncSession, item: ClassSession, now: datetime) -> int:
    """Expire pending reservations past their deadline for a locked class."""
    overdue = await session.scalars(
        select(Booking).where(
            Booking.class_session_id == item.id,
            Booking.status == "pending_payment",
            Booking.expires_at <= now,
        )
    )
    count = 0
    for booking in overdue:
        await expire_reservation(session, booking, "reservation_expired", now)
        count += 1
    return count


async def next_waitlist_rank(session: AsyncSession, class_id: UUID) -> Decimal:
    """Rank for a new entry: after every existing entry of the class (caller holds the lock)."""
    highest = await session.scalar(
        select(func.max(WaitlistEntry.rank)).where(WaitlistEntry.class_session_id == class_id)
    )
    return Decimal(highest or 0) + 1


async def promote_waiters(session: AsyncSession, item: ClassSession, now: datetime) -> int:
    """Offer opened places to waiting students in queue order under the class lock.

    The queue is ordered by (rank, created_at); rank follows arrival order unless the owner
    moved an entry (FR-057).
    """
    if item.status != "scheduled" or utc(item.starts_at) <= now:
        return 0
    available = item.capacity - await used_capacity(session, item.id, now)
    promoted = 0
    while available > 0:
        entry = await session.scalar(
            select(WaitlistEntry)
            .where(WaitlistEntry.class_session_id == item.id, WaitlistEntry.status == "waiting")
            .order_by(WaitlistEntry.rank, WaitlistEntry.created_at, WaitlistEntry.id)
            .limit(1)
        )
        if entry is None:
            break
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
        entry.version += 1
        entry.updated_at = now
        await session.flush()
        await record_waitlist_event(session, entry, "studio.waitlist.offer.created", now)
        available -= 1
        promoted += 1
    return promoted


async def settle_class(session: AsyncSession, item: ClassSession, now: datetime) -> None:
    """Apply lazy expiry then promotion; call after every capacity-changing transition."""
    await expire_overdue(session, item, now)
    await promote_waiters(session, item, now)


async def create_booking(
    session: AsyncSession,
    *,
    class_id: UUID,
    student_id: UUID,
    idempotency_key: str,
    now: datetime | None = None,
) -> BookingOutcome:
    """Reserve a place, confirm a free class immediately, or join the FIFO waitlist."""
    current_time = now or datetime.now(UTC)
    replay = await _idempotent_replay(session, student_id, idempotency_key, class_id)
    if replay is not None:
        return replay

    item = await lock_class(session, class_id)
    if item.status != "scheduled" or utc(item.starts_at) <= current_time:
        raise BookingError("Class is not bookable")
    if item.teacher_user_id == student_id:
        # A teacher can't book or waitlist a class they teach (010 T106).
        raise BookingError("You teach this class", code="booking.own_class")
    await settle_class(session, item, current_time)

    if await session.scalar(
        select(Booking.id).where(
            Booking.class_session_id == class_id,
            Booking.student_user_id == student_id,
            Booking.status.in_(("pending_payment", "confirmed")),
        )
    ):
        raise BookingError("You already have an active booking for this class")
    if await session.scalar(
        select(WaitlistEntry.id).where(
            WaitlistEntry.class_session_id == class_id,
            WaitlistEntry.student_user_id == student_id,
            WaitlistEntry.status.in_(("waiting", "offered")),
        )
    ):
        raise BookingError("You are already on the waitlist for this class")

    available = item.capacity - await used_capacity(session, class_id, current_time)
    if available > 0:
        free = item.price_minor == 0
        booking = await _new_booking(
            session,
            item,
            student_id,
            idempotency_key=idempotency_key,
            now=current_time,
            expires_at=None if free else current_time + offer_window(),
        )
        return BookingOutcome(booking=booking)

    entry = WaitlistEntry(
        class_session_id=class_id,
        student_user_id=student_id,
        status="waiting",
        idempotency_key=idempotency_key,
        rank=await next_waitlist_rank(session, class_id),
        version=1,
        created_at=current_time,
        updated_at=current_time,
    )
    session.add(entry)
    await session.flush()
    await record_waitlist_event(session, entry, "studio.waitlist.joined", current_time)
    return BookingOutcome(waitlist_entry=entry)


async def confirm_booking(
    session: AsyncSession,
    *,
    booking_id: UUID,
    settlement_type: str,
    settlement_reference: UUID,
    idempotency_key: str,
    now: datetime | None = None,
) -> Booking:
    """Confirm a pending reservation after verified payment or pass consumption."""
    current_time = now or datetime.now(UTC)
    booking = await session.get(Booking, booking_id)
    if booking is None:
        raise BookingError("Booking not found", 404)
    item = await lock_class(session, booking.class_session_id)
    await session.refresh(booking)

    if booking.status == "confirmed":
        if (
            booking.settlement_type == settlement_type
            and _reference(booking, settlement_type) == settlement_reference
        ):
            return booking
        raise BookingError("Booking was settled by a different operation")
    if booking.status != "pending_payment":
        raise BookingError(f"Booking is {booking.status}")
    if booking.expires_at is None or utc(booking.expires_at) <= current_time:
        await settle_class(session, item, current_time)
        raise BookingError("Reservation expired before settlement")

    booking.status = "confirmed"
    booking.confirmed_at = current_time
    booking.expires_at = None
    booking.settlement_type = settlement_type
    booking.settlement_idempotency_key = idempotency_key
    if settlement_type == "payment":
        booking.payment_reference = settlement_reference
    else:
        booking.pass_reference = settlement_reference
    booking.version += 1
    entry = await session.scalar(
        select(WaitlistEntry).where(WaitlistEntry.offered_booking_id == booking.id)
    )
    if entry is not None and entry.status == "offered":
        entry.status = "converted"
        entry.version += 1
        entry.updated_at = current_time
    await session.flush()
    await record_booking_event(session, booking, "studio.booking.confirmed", current_time)
    return booking


async def expire_booking(
    session: AsyncSession,
    *,
    booking_id: UUID,
    reason: str,
    now: datetime | None = None,
) -> Booking:
    """Release a pending reservation (payment failed/cancelled or expired) idempotently."""
    current_time = now or datetime.now(UTC)
    booking = await session.get(Booking, booking_id)
    if booking is None:
        raise BookingError("Booking not found", 404)
    item = await lock_class(session, booking.class_session_id)
    await session.refresh(booking)
    if booking.status == "expired":
        return booking
    if booking.status != "pending_payment":
        raise BookingError(f"Booking is {booking.status}")
    await expire_reservation(session, booking, reason, current_time)
    await promote_waiters(session, item, current_time)
    return booking


async def expire_all_overdue(session: AsyncSession, now: datetime | None = None) -> int:
    """Background sweep: expire overdue reservations class by class and promote waiters."""
    current_time = now or datetime.now(UTC)
    class_ids = set(
        await session.scalars(
            select(Booking.class_session_id).where(
                Booking.status == "pending_payment", Booking.expires_at <= current_time
            )
        )
    )
    total = 0
    for class_id in class_ids:
        item = await lock_class(session, class_id)
        total += await expire_overdue(session, item, current_time)
        await promote_waiters(session, item, current_time)
    return total


async def studio_currency(session: AsyncSession) -> str:
    """Return the configured single-studio currency."""
    currency = await session.scalar(select(Studio.currency))
    if currency is None:
        raise BookingError("Studio is not configured", 503)
    return currency


async def _new_booking(
    session: AsyncSession,
    item: ClassSession,
    student_id: UUID,
    *,
    idempotency_key: str,
    now: datetime,
    expires_at: datetime | None,
) -> Booking:
    free = item.price_minor == 0
    booking = Booking(
        class_session_id=item.id,
        student_user_id=student_id,
        status="confirmed" if free and expires_at is None else "pending_payment",
        price_minor=item.price_minor,
        currency=await studio_currency(session),
        settlement_type="free" if free and expires_at is None else None,
        idempotency_key=idempotency_key,
        expires_at=expires_at,
        confirmed_at=now if free and expires_at is None else None,
        version=1,
        created_at=now,
        updated_at=now,
    )
    session.add(booking)
    await session.flush()
    event = (
        "studio.booking.confirmed" if booking.status == "confirmed" else "studio.booking.pending"
    )
    await record_booking_event(session, booking, event, now)
    return booking


async def expire_reservation(
    session: AsyncSession, booking: Booking, reason: str, now: datetime
) -> None:
    booking.status = "expired"
    booking.cancel_reason = reason
    booking.version += 1
    booking.updated_at = now
    entry = await session.scalar(
        select(WaitlistEntry).where(WaitlistEntry.offered_booking_id == booking.id)
    )
    if entry is not None and entry.status == "offered":
        entry.status = "expired"
        entry.version += 1
        entry.updated_at = now
        await session.flush()
        await record_waitlist_event(session, entry, "studio.waitlist.offer.expired", now)
    await session.flush()
    await record_booking_event(session, booking, "studio.booking.expired", now)


async def _idempotent_replay(
    session: AsyncSession, student_id: UUID, key: str, class_id: UUID
) -> BookingOutcome | None:
    booking = await session.scalar(
        select(Booking).where(Booking.student_user_id == student_id, Booking.idempotency_key == key)
    )
    if booking is not None:
        if booking.class_session_id != class_id:
            raise BookingError("Idempotency key was used for a different request", 422)
        return BookingOutcome(booking=booking)
    entry = await session.scalar(
        select(WaitlistEntry).where(
            WaitlistEntry.student_user_id == student_id, WaitlistEntry.idempotency_key == key
        )
    )
    if entry is not None:
        if entry.class_session_id != class_id:
            raise BookingError("Idempotency key was used for a different request", 422)
        return BookingOutcome(waitlist_entry=entry)
    return None


def _reference(booking: Booking, settlement_type: str) -> UUID | None:
    return booking.payment_reference if settlement_type == "payment" else booking.pass_reference
