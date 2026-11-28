"""Individual class scheduling, booked-class change review, capacity floor, and archival.

Weekly series reuse these per-class functions (``create_class``, ``_apply``) from
``studio.domain.class_series``; a class of a series edited here on its own is marked
``series_customized`` so a later "this and following classes" change can say it overwrites it.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from studio.api.errors import PlanningProblem
from studio.domain.bookings import BookingError, lock_class, promote_waiters, used_capacity, utc
from studio.events.booking_events import record_booking_event
from studio.events.outbox import enqueue_event
from studio.events.waitlist_events import record_waitlist_event
from studio.models import Booking, ClassChangeProposal, ClassSession, Studio, WaitlistEntry
from studio.models.class_level import ALL_LEVELS_ID

# Changes that students must be told about and that need explicit confirmation when booked.
_REVIEWED_FIELDS = {
    "startsAt": "time",
    "endsAt": "time",
    "locationId": "location",
    "capacity": "capacity",
    "teacherId": "teacher",
}
_FIELD_COLUMNS = {
    "title": "title",
    "titleEn": "title_en",
    "description": "description",
    "descriptionEn": "description_en",
    "levelId": "level_id",
    "startsAt": "starts_at",
    "endsAt": "ends_at",
    "locationId": "location_id",
    "capacity": "capacity",
    "teacherId": "teacher_user_id",
    "priceMinor": "price_minor",
}
# A class lasts at most 12 hours (feature 004, FR-016); the database checks it too.
MAX_CLASS_DURATION = timedelta(hours=12)


async def active_booking_count(session: AsyncSession, class_id: UUID) -> int:
    """Count confirmed bookings and pending reservations (students who must be told)."""
    rows = await session.scalars(
        select(Booking.id).where(
            Booking.class_session_id == class_id,
            Booking.status.in_(("pending_payment", "confirmed")),
        )
    )
    return len(rows.all())


async def create_class(
    session: AsyncSession, creator_id: UUID, data: dict[str, Any], now: datetime | None = None
) -> ClassSession:
    """Schedule one class in the studio's time zone.

    Weekly series (``domain/class_series.py``) call this once per class and pass
    ``seriesId`` and ``seriesPosition`` in ``data``.
    """
    current_time = now or datetime.now(UTC)
    timezone = await session.scalar(select(Studio.timezone))
    if timezone is None:
        raise BookingError("Studio is not configured", 503)
    starts_at, ends_at = utc(data["startsAt"]), utc(data["endsAt"])
    _validate_times(starts_at, ends_at, current_time)
    item = ClassSession(
        teacher_user_id=data.get("teacherId") or creator_id,
        title=data["title"].strip(),
        title_en=(data.get("titleEn") or "").strip() or None,
        description=data.get("description") or "",
        description_en=data.get("descriptionEn") or None,
        level_id=data.get("levelId") or ALL_LEVELS_ID,
        starts_at=starts_at,
        ends_at=ends_at,
        studio_timezone=timezone,
        location_id=data.get("locationId"),
        capacity=data["capacity"],
        price_minor=data.get("priceMinor", 0),
        status="scheduled",
        series_id=data.get("seriesId"),
        series_position=data.get("seriesPosition"),
        version=1,
        created_by_user_id=creator_id,
    )
    session.add(item)
    await session.flush()
    await _class_event(session, item, "studio.class.created", None, current_time)
    return item


async def update_class(
    session: AsyncSession,
    class_id: UUID,
    editor_id: UUID,
    changes: dict[str, Any],
    expected_version: int,
    now: datetime | None = None,
) -> ClassSession | ClassChangeProposal:
    """Apply directly, or return a proposal when booked students would be affected."""
    current_time = now or datetime.now(UTC)
    item = await lock_class(session, class_id)
    if item.version != expected_version:
        raise PlanningProblem(
            412, "class.stale_version", None, "The class was changed by someone else; reload"
        )
    if item.status != "scheduled":
        raise PlanningProblem(409, "class.not_scheduled", None, f"Class is {item.status}")
    if "capacity" in changes:
        if changes["capacity"] < await used_capacity(session, class_id, current_time):
            raise _capacity_below_reservations()
    starts_at = utc(changes.get("startsAt", item.starts_at))
    ends_at = utc(changes.get("endsAt", item.ends_at))
    if "startsAt" in changes or "endsAt" in changes:
        _validate_times(starts_at, ends_at, current_time)

    affected = await active_booking_count(session, class_id)
    if affected and any(field in changes for field in _REVIEWED_FIELDS):
        proposal = ClassChangeProposal(
            class_session_id=class_id,
            changes=_serializable(changes),
            base_version=item.version,
            affected_booking_count=affected,
            status="pending_confirmation",
            proposed_by_user_id=editor_id,
        )
        session.add(proposal)
        await session.flush()
        return proposal
    _mark_customized(item)
    await _apply(session, item, changes, current_time)
    return item


async def confirm_change(
    session: AsyncSession,
    class_id: UUID,
    proposal_id: UUID,
    confirmer_id: UUID,
    now: datetime | None = None,
) -> ClassSession:
    """Apply a reviewed proposal if the class has not changed since it was proposed."""
    current_time = now or datetime.now(UTC)
    item = await lock_class(session, class_id)
    proposal = await session.get(ClassChangeProposal, proposal_id)
    if proposal is None or proposal.class_session_id != class_id:
        raise BookingError("Change proposal not found", 404)
    if proposal.status == "confirmed":
        return item
    if proposal.status != "pending_confirmation" or proposal.base_version != item.version:
        proposal.status = "rejected"
        raise BookingError("The class changed after this proposal; propose the change again")
    changes = dict(proposal.changes)
    for key in ("startsAt", "endsAt"):
        if key in changes:
            changes[key] = datetime.fromisoformat(changes[key])
    for key in ("teacherId", "levelId", "locationId"):
        if changes.get(key) is not None:
            changes[key] = UUID(changes[key])
    if "capacity" in changes and changes["capacity"] < await used_capacity(
        session, class_id, current_time
    ):
        raise _capacity_below_reservations()
    _mark_customized(item)
    await _apply(session, item, changes, current_time)
    proposal.status = "confirmed"
    proposal.confirmed_by_user_id = confirmer_id
    await session.flush()
    return item


async def archive_class(
    session: AsyncSession, class_id: UUID, expected_version: int, now: datetime | None = None
) -> ClassSession:
    """Archive a class without active bookings; booked classes must be cancelled first."""
    current_time = now or datetime.now(UTC)
    item = await lock_class(session, class_id)
    if item.version != expected_version:
        raise BookingError("The class was changed by someone else; reload and retry", 412)
    if item.status == "archived":
        return item
    if await active_booking_count(session, class_id):
        raise BookingError("Cancel this booked class before archiving it")
    item.status = "archived"
    item.version += 1
    await session.flush()
    await _class_event(session, item, "studio.class.updated", ["status"], current_time)
    return item


async def teacher_future_classes(
    session: AsyncSession, teacher_id: UUID, now: datetime | None = None
) -> tuple[list[ClassSession], list[ClassSession]]:
    """Split a teacher's future scheduled classes into (booked, unbooked) for offboarding."""
    current_time = now or datetime.now(UTC)
    items = (
        await session.scalars(
            select(ClassSession)
            .where(
                ClassSession.teacher_user_id == teacher_id,
                ClassSession.status == "scheduled",
                ClassSession.ends_at > current_time,
            )
            .order_by(ClassSession.starts_at)
        )
    ).all()
    booked: list[ClassSession] = []
    unbooked: list[ClassSession] = []
    for item in items:
        (booked if await active_booking_count(session, item.id) else unbooked).append(item)
    return booked, unbooked


async def cancel_unbooked_classes(
    session: AsyncSession, teacher_id: UUID, now: datetime | None = None
) -> int:
    """Cancel an offboarded teacher's remaining unbooked future classes (FR-019).

    Refused while any booked future class remains, since those need the owner's explicit
    reassignment or cancellation with student notice. Idempotent: a repeat cancels nothing.
    """
    current_time = now or datetime.now(UTC)
    booked, unbooked = await teacher_future_classes(session, teacher_id, current_time)
    if booked:
        raise BookingError(f"{len(booked)} booked future class(es) must be resolved first")
    for listed in unbooked:
        item = await lock_class(session, listed.id)
        if item.status != "scheduled" or await active_booking_count(session, item.id):
            raise BookingError("A class was booked meanwhile; resolve it first")
        waiting = await session.scalars(
            select(WaitlistEntry).where(
                WaitlistEntry.class_session_id == item.id,
                WaitlistEntry.status.in_(("waiting", "offered")),
            )
        )
        for entry in waiting.all():
            entry.status = "expired"
            entry.version += 1
            await session.flush()
            await record_waitlist_event(
                session, entry, "studio.waitlist.offer.expired", current_time
            )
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
    return len(unbooked)


async def _apply(
    session: AsyncSession, item: ClassSession, changes: dict[str, Any], now: datetime
) -> None:
    categories: set[str] = set()
    for field, value in changes.items():
        column = _FIELD_COLUMNS[field]
        if field in ("startsAt", "endsAt"):
            value = utc(value)
        if getattr(item, column) != value:
            setattr(item, column, value)
            categories.add(_REVIEWED_FIELDS.get(field, ""))
    categories.discard("")
    item.version += 1
    await session.flush()
    await _class_event(session, item, "studio.class.updated", sorted(categories) or None, now)
    if categories:
        await _notify_booked_students(session, item, sorted(categories), now)
    if "capacity" in changes:
        await promote_waiters(session, item, now)


async def _notify_booked_students(
    session: AsyncSession, item: ClassSession, categories: list[str], now: datetime
) -> None:
    """Tell each booked student privately that their class changed (FR-018, SC-021)."""
    bookings = await session.scalars(
        select(Booking).where(
            Booking.class_session_id == item.id,
            Booking.status.in_(("pending_payment", "confirmed")),
        )
    )
    for booking in bookings.all():
        await record_booking_event(
            session, booking, "studio.booking.class_changed", now, change_categories=categories
        )


def _mark_customized(item: ClassSession) -> None:
    """A class of a series changed on its own; a later series change will overwrite it."""
    if item.series_id is not None:
        item.series_customized = True


def _validate_times(starts_at: datetime, ends_at: datetime, now: datetime) -> None:
    """Planning problems for the time fields; the form shows them under the matching input."""
    if ends_at <= starts_at:
        raise PlanningProblem(
            422, "class.end_before_start", "duration", "Class must end after it starts"
        )
    if ends_at - starts_at > MAX_CLASS_DURATION:
        raise PlanningProblem(
            422, "class.duration_too_long", "duration", "A class lasts at most 12 hours"
        )
    if starts_at <= now:
        raise PlanningProblem(
            422, "class.start_in_past", "startsAt", "Classes must be scheduled in the future"
        )


def _capacity_below_reservations() -> PlanningProblem:
    return PlanningProblem(
        409,
        "class.capacity_below_reservations",
        "capacity",
        "Capacity cannot be reduced below active reservations",
    )


def _serializable(changes: dict[str, Any]) -> dict[str, Any]:
    return {
        key: (utc(value).isoformat() if isinstance(value, datetime) else str(value))
        if key in ("startsAt", "endsAt", "teacherId", "levelId", "locationId") and value is not None
        else value
        for key, value in changes.items()
    }


async def _class_event(
    session: AsyncSession,
    item: ClassSession,
    event_type: str,
    categories: list[str] | None,
    now: datetime,
) -> None:
    data: dict[str, Any] = {"changeCategories": categories} if categories else {}
    # A hint for clients to refetch a planning week once per series (feature 004 events).
    if event_type == "studio.class.created" and item.series_id is not None:
        data["seriesId"] = str(item.series_id)
    await enqueue_event(
        session,
        event_id=uuid4(),
        event_type=event_type,
        aggregate_type="class",
        aggregate_id=item.id,
        aggregate_version=item.version,
        occurred_at=now,
        data=data or None,
    )
