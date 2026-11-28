"""Attendance recording and the minimal roster projection (name, email, statuses)."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

from iris_security.authorization import Principal, Role
from sqlalchemy import and_, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from studio.api.errors import PlanningProblem
from studio.domain.bookings import lock_class, utc
from studio.events.outbox import enqueue_event
from studio.models import AttendanceRecord, Booking, ClassSession

ROSTER_STATUSES = ("pending_payment", "confirmed", "attended", "absent")

PROFESSOR_WINDOW = timedelta(days=7)
MARKABLE_CLASS_STATUSES = ("scheduled", "completed")
ATTENDANCE_LEAD = timedelta(minutes=30)


def attendance_opens_at(starts_at: datetime) -> datetime:
    """Instant attendance recording opens: 30 minutes before the class starts (012 FR-010).

    Applies to every caller, the owner included. The returned instant itself is open.
    """
    return utc(starts_at) - ATTENDANCE_LEAD


def attendance_window_end(ends_at: datetime, tz: str) -> datetime:
    """Instant the assigned professor's attendance window closes (FR-016a), in UTC.

    Same wall-clock time 7 calendar days after the class ends in time zone ``tz`` (the
    class's own ``studio_timezone``), so a daylight-saving change does not shift it. A wall
    time that does not exist on the target day resolves with ``fold=0``. Naive values are
    read as UTC. The returned instant itself is still inside the window; use
    :func:`within_attendance_window` for the comparison.
    """
    local = utc(ends_at).astimezone(ZoneInfo(tz))
    return (local + PROFESSOR_WINDOW).replace(fold=0).astimezone(UTC)


def within_attendance_window(now: datetime, window_end: datetime) -> bool:
    """Inclusive check: ``now == window_end`` is inside, one second later is outside."""
    return utc(now) <= utc(window_end)


def roster_payment_status(booking: Booking) -> str:
    """Summarize settlement for teachers without exposing payment details."""
    if booking.settlement_type == "free" or booking.price_minor == 0:
        return "not_required"
    if booking.settlement_type == "pass":
        return "pass"
    if booking.settlement_type == "payment":
        return "paid"
    return "pending"


async def roster_bookings(
    session: AsyncSession,
    class_id: UUID,
    *,
    status: str | None = None,
    after: tuple[datetime, UUID] | None = None,
    limit: int | None = None,
) -> list[Booking]:
    """Active and attendance-recorded bookings for a class, oldest first.

    ``status`` narrows to one booking status, ``after`` is the ``(createdAt, id)`` of the last
    row already read, and ``limit`` caps the rows returned (callers ask for one extra to learn
    whether another page exists).
    """
    statement = select(Booking).where(
        Booking.class_session_id == class_id, Booking.status.in_(ROSTER_STATUSES)
    )
    if status is not None:
        statement = statement.where(Booking.status == status)
    if after is not None:
        statement = statement.where(
            or_(
                Booking.created_at > after[0],
                and_(Booking.created_at == after[0], Booking.id > after[1]),
            )
        )
    statement = statement.order_by(Booking.created_at, Booking.id)
    if limit is not None:
        statement = statement.limit(limit)
    return list((await session.scalars(statement)).all())


def read_only_reason(item: ClassSession, principal: Principal, now: datetime) -> str | None:
    """Why the attendance list is read-only for this caller (FR-016c), or ``None``.

    ``cancelled`` covers cancelled and archived classes, ``not_started`` applies to everyone,
    and ``window_closed`` only to a professor (the owner is never limited by the window).
    """
    if item.status not in MARKABLE_CLASS_STATUSES:
        return "cancelled"
    if utc(now) < attendance_opens_at(item.starts_at):
        return "not_started"
    if Role.OWNER not in principal.roles and not within_attendance_window(
        now, attendance_window_end(item.ends_at, item.studio_timezone)
    ):
        return "window_closed"
    return None


@dataclass
class AttendanceResult:
    """Outcome of one ``record_attendance`` request."""

    attended: int = 0
    absent: int = 0
    cleared: int = 0
    skipped: list[dict[str, str]] = field(default_factory=list)
    saved: list[AttendanceRecord] = field(default_factory=list)
    version: int = 0
    changed: bool = False
    """At least one booking changed state (the attendance version went up)."""
    after_window: bool = False
    """The owner saved after the professor window closed (audit hook, T021)."""
    changed_bookings: list[tuple[UUID, str]] = field(default_factory=list)
    """Bookings whose mark this request changed, with the new state (``not_marked`` for clears)."""
    cleared_booking_ids: list[UUID] = field(default_factory=list)
    """Bookings the owner set back to not marked (audit hook, T021)."""


def _refusal(status: int, code: str, detail: str, field_name: str | None = None) -> PlanningProblem:
    return PlanningProblem(status, code, field_name, detail)


async def record_attendance(
    session: AsyncSession,
    class_id: UUID,
    recorder_id: UUID,
    records: list[dict[str, Any]],
    now: datetime | None = None,
    *,
    owner: bool = False,
    expected_version: int | None = None,
) -> AttendanceResult:
    """Mark bookings attended/absent (or, for the owner, back to not marked) from 30 minutes
    before the class starts.

    Every refusal is raised before the first write, so a refused request changes nothing:
    class not markable, not started, professor window closed, ``not_marked`` from a
    professor, stale ``expected_version`` (the ``If-Match`` value, ``None`` when absent), and
    a booking of another class. Cancelled and pending-payment rows are skipped and reported.
    The class attendance version goes up once when at least one booking changed. Pass
    balances are never touched.
    """
    current_time = now or datetime.now(UTC)
    item = await lock_class(session, class_id)
    if item.status not in MARKABLE_CLASS_STATUSES:
        raise _refusal(409, "attendance_class_not_markable", f"Class is {item.status}")
    if utc(current_time) < attendance_opens_at(item.starts_at):
        raise _refusal(
            409,
            "attendance_not_started",
            "Attendance can be recorded 30 minutes before the class starts",
        )
    after_window = not within_attendance_window(
        current_time, attendance_window_end(item.ends_at, item.studio_timezone)
    )
    if after_window and not owner:
        raise _refusal(403, "attendance_window_closed", "The attendance window is closed")
    if not owner and any(record["status"] == "not_marked" for record in records):
        raise _refusal(
            403, "attendance_clear_owner_only", "Only the owner can clear a saved attendance mark"
        )
    if expected_version is not None and expected_version != item.attendance_version:
        problem = _refusal(
            412, "attendance_version_conflict", "Attendance changed since the list was opened"
        )
        problem.headers = {"ETag": f'"{item.attendance_version}"'}
        raise problem
    bookings: dict[UUID, Booking] = {}
    for index, record in enumerate(records):
        booking = await session.get(Booking, record["bookingId"])
        if booking is None or booking.class_session_id != class_id:
            raise _refusal(
                422,
                "attendance_booking_not_in_class",
                "Booking does not belong to this class",
                f"records[{index}].bookingId",
            )
        bookings[booking.id] = booking

    result = AttendanceResult(after_window=after_window and owner)
    for record in records:
        booking = bookings[record["bookingId"]]
        wanted = record["status"]
        if booking.status not in ("confirmed", "attended", "absent"):
            reason = "pending_payment" if booking.status == "pending_payment" else "cancelled"
            result.skipped.append({"bookingId": str(booking.id), "reason": reason})
            continue
        existing = await session.scalar(
            select(AttendanceRecord).where(AttendanceRecord.booking_id == booking.id)
        )
        if wanted == "not_marked":
            if existing is not None or booking.status != "confirmed":
                result.changed_bookings.append((booking.id, "not_marked"))
            if existing is not None:
                await session.delete(existing)
            if booking.status != "confirmed":
                booking.status = "confirmed"
                booking.version += 1
                result.changed = True
            result.cleared += 1
            result.cleared_booking_ids.append(booking.id)
            continue
        if existing is None:
            existing = AttendanceRecord(booking_id=booking.id, recorded_at=current_time)
            session.add(existing)
        if existing.status != wanted or booking.status != wanted:
            existing.status = wanted
            existing.recorded_by_user_id = recorder_id
            existing.recorded_at = current_time
            result.changed = True
            result.changed_bookings.append((booking.id, wanted))
        if booking.status != wanted:
            booking.status = wanted
            booking.version += 1
        result.saved.append(existing)
        if wanted == "attended":
            result.attended += 1
        else:
            result.absent += 1
    if result.changed:
        item.attendance_version += 1
        item.version += 1
    result.version = item.attendance_version
    await session.flush()
    if result.changed:
        await enqueue_event(
            session,
            event_id=uuid4(),
            event_type="studio.attendance.updated",
            aggregate_type="class",
            aggregate_id=item.id,
            aggregate_version=item.version,
            occurred_at=current_time,
            data={"classId": str(item.id), "teacherId": str(item.teacher_user_id)},
        )
    return result
