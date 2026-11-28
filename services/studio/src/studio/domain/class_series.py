"""Weekly class series (feature 004, US4): generation, creation, and reviewed changes.

A series is a rule (ISO weekday, wall-clock start, duration, studio time zone, count). Every
class of the series stays a full class and goes through the existing per-class code paths:
``create_class`` when the series is created, ``_apply`` when a "this and following classes"
change is confirmed (events and booked-student notices included), and ``cancel_class`` when
such a cancellation is confirmed (refunds and pass restorations included).

Changes and cancellations from one class onwards are two-step. The proposal snapshots every
class in scope with its version; confirmation locks them, refuses with
``series.changed_since_proposal`` if any has changed, and otherwise applies all of them in the
caller's transaction. A change of weekday, start time, or duration splits the series so that
each stored rule stays true for its classes.

Authorization is the caller's job: the API checks every class returned by
:func:`series_scope` (or listed in a proposal) before calling the functions here.
"""

from __future__ import annotations

import hashlib
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from typing import Any
from uuid import UUID
from zoneinfo import ZoneInfo

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from studio.api.errors import PlanningProblem
from studio.domain.bookings import BookingError, lock_class, used_capacity, utc
from studio.domain.class_admin import (
    _apply,
    _capacity_below_reservations,
    active_booking_count,
    create_class,
)
from studio.domain.class_cancellation import cancel_class
from studio.domain.conflicts import conflict_snapshot, find_conflicts
from studio.models import ClassSeries, ClassSession, SeriesChangeProposal, Studio

MIN_SERIES_COUNT = 2
MAX_SERIES_COUNT = 52
# Changing any of these from one class onwards rewrites the rule, so the series splits.
RULE_FIELDS = ("weekday", "startTime", "durationMinutes")
# Per-class cancellation keys are "{key}:{classId}"; the column holds 128 characters.
_MAX_CANCEL_KEY_PREFIX = 128 - 37


@dataclass(frozen=True)
class Occurrence:
    """One generated class time: its position, studio-local date, and UTC instants."""

    position: int
    local_date: date
    starts_at: datetime
    ends_at: datetime
    nonexistent: bool = False


def weekly_occurrences(
    first_date: date, start_time: time, duration_minutes: int, count: int, timezone: str
) -> list[Occurrence]:
    """Generate ``count`` weekly class times from ``first_date`` in the studio time zone.

    Every class starts at the same local wall-clock time on the weekday of ``first_date``,
    so its UTC instant moves across a DST change. An ambiguous autumn time takes its first
    occurrence (``fold=0``). A time that does not exist (spring-forward gap) refuses the
    whole series with ``series.nonexistent_local_time``, listing the affected positions.
    """
    _require_count(count)
    occurrences = _occurrences(first_date, start_time, duration_minutes, count, timezone)
    _refuse_nonexistent(occurrences)
    return occurrences


async def preview_series(
    session: AsyncSession, data: dict[str, Any], teacher_id: UUID, now: datetime | None = None
) -> tuple[str, list[tuple[Occurrence, list[str], list[dict[str, Any]]]]]:
    """Return the studio time zone and, per date, its problem codes and conflict snapshots.

    Nothing is written. Problems are reported per date instead of raised, so the form can
    show all of them at once; level and location checks are the API's (one per request).
    """
    current_time = now or datetime.now(UTC)
    timezone = await _studio_timezone(session)
    _require_count(data["count"])
    occurrences = _occurrences(
        data["firstDate"], data["startTime"], data["durationMinutes"], data["count"], timezone
    )
    conflicts = await find_conflicts(
        session,
        [(item.starts_at, item.ends_at) for item in occurrences],
        teacher_id,
        data.get("locationId"),
    )
    return timezone, [
        (item, _problems(item, current_time), [conflict_snapshot(c) for c in found])
        for item, found in zip(occurrences, conflicts, strict=True)
    ]


async def create_series(
    session: AsyncSession,
    creator_id: UUID,
    data: dict[str, Any],
    idempotency_key: str,
    now: datetime | None = None,
) -> tuple[ClassSeries, list[ClassSession]]:
    """Create the series and all its classes in the caller's transaction, or nothing.

    ``data`` holds the ``ClassSeriesInput`` fields with ``teacherId`` resolved. A replay with
    the same creator and key returns the existing series and its classes unchanged.
    """
    existing = await session.scalar(
        select(ClassSeries).where(
            ClassSeries.created_by_user_id == creator_id,
            ClassSeries.idempotency_key == idempotency_key,
        )
    )
    if existing is not None:
        return existing, await _series_classes(session, existing.id)

    current_time = now or datetime.now(UTC)
    timezone = await _studio_timezone(session)
    occurrences = weekly_occurrences(
        data["firstDate"], data["startTime"], data["durationMinutes"], data["count"], timezone
    )
    _refuse_past(occurrences, current_time)
    series = ClassSeries(
        weekday=data["firstDate"].isoweekday(),
        local_start_time=data["startTime"],
        duration_minutes=data["durationMinutes"],
        timezone=timezone,
        class_count=len(occurrences),
        created_by_user_id=creator_id,
        idempotency_key=idempotency_key,
    )
    session.add(series)
    await session.flush()
    fields = {
        key: data.get(key)
        for key in (
            "title",
            "titleEn",
            "description",
            "descriptionEn",
            "levelId",
            "teacherId",
            "locationId",
            "capacity",
            "priceMinor",
        )
    }
    classes = [
        await create_class(
            session,
            creator_id,
            {
                **fields,
                "startsAt": occurrence.starts_at,
                "endsAt": occurrence.ends_at,
                "seriesId": series.id,
                "seriesPosition": occurrence.position,
            },
            current_time,
        )
        for occurrence in occurrences
    ]
    return series, classes


async def series_scope(
    session: AsyncSession,
    series_id: UUID,
    from_class_id: UUID,
    from_class_version: int,
    now: datetime | None = None,
) -> tuple[ClassSeries, list[ClassSession]]:
    """The series and its classes from ``from_class_id`` on that a series change may touch.

    Only scheduled classes that have not started are in scope; past, started, cancelled,
    completed, and archived ones are never changed.
    """
    current_time = now or datetime.now(UTC)
    series = await session.get(ClassSeries, series_id)
    origin = await session.get(ClassSession, from_class_id)
    if series is None or origin is None or origin.series_id != series_id:
        raise BookingError("Class series not found", 404)
    if origin.version != from_class_version:
        raise PlanningProblem(
            412, "class.stale_version", None, "The class was changed by someone else; reload"
        )
    if origin.status != "scheduled" or utc(origin.starts_at) <= current_time:
        raise PlanningProblem(409, "class.not_scheduled", None, f"Class is {origin.status}")
    scope = (
        await session.scalars(
            select(ClassSession)
            .where(
                ClassSession.series_id == series_id,
                ClassSession.series_position >= origin.series_position,
                ClassSession.status == "scheduled",
                ClassSession.starts_at > current_time,
            )
            .order_by(ClassSession.series_position)
        )
    ).all()
    return series, list(scope)


async def propose_series_change(
    session: AsyncSession,
    series: ClassSeries,
    scope: list[ClassSession],
    changes: dict[str, Any],
    proposer_id: UUID,
    now: datetime | None = None,
) -> SeriesChangeProposal:
    """Snapshot the classes in scope with their new times, bookings, and conflicts.

    ``changes`` holds ``ClassPatch`` fields and/or rule fields (``weekday``, ``startTime``
    as a ``time``, ``durationMinutes``). Nothing is applied until confirmation.
    """
    current_time = now or datetime.now(UTC)
    times = _rescheduled_times(series, scope, changes, current_time)
    if "capacity" in changes:
        too_small = [
            item
            for item in scope
            if changes["capacity"] < await used_capacity(session, item.id, current_time)
        ]
        if too_small:
            problem = _capacity_below_reservations()
            problem.items = [_problem_item(item, problem.code) for item in too_small]
            raise problem
    items = []
    for item in scope:
        starts_at, ends_at = times.get(item.id, (utc(item.starts_at), utc(item.ends_at)))
        items.append(
            {
                "classId": str(item.id),
                "version": item.version,
                "position": item.series_position,
                "startsAt": starts_at.isoformat(),
                "endsAt": ends_at.isoformat(),
                "bookedCount": await active_booking_count(session, item.id),
                "customized": bool(item.series_customized),
                "teacherId": str(changes.get("teacherId") or item.teacher_user_id),
                "locationId": _location_after(item, changes),
            }
        )
    await _attach_conflicts(session, items)
    proposal = SeriesChangeProposal(
        series_id=series.id,
        from_class_id=scope[0].id,
        kind="change",
        changes=_serializable(changes),
        items=items,
        status="pending_confirmation",
        proposed_by_user_id=proposer_id,
    )
    session.add(proposal)
    await session.flush()
    return proposal


async def cancel_replay(
    session: AsyncSession, series_id: UUID, proposer_id: UUID, idempotency_key: str
) -> SeriesChangeProposal | None:
    """The cancel proposal this person already made with this key, if any.

    Checked before the scope, so a retried request returns the first proposal (even once it
    is confirmed and its classes are cancelled) and never leads to a second cancellation.
    """
    return await session.scalar(
        select(SeriesChangeProposal).where(
            SeriesChangeProposal.series_id == series_id,
            SeriesChangeProposal.proposed_by_user_id == proposer_id,
            SeriesChangeProposal.idempotency_key == idempotency_key,
        )
    )


async def propose_series_cancel(
    session: AsyncSession,
    series: ClassSeries,
    scope: list[ClassSession],
    reason: str,
    idempotency_key: str,
    proposer_id: UUID,
) -> SeriesChangeProposal:
    """Snapshot the classes a "this and following classes" cancellation would cancel."""
    items = [
        {
            "classId": str(item.id),
            "version": item.version,
            "position": item.series_position,
            "startsAt": utc(item.starts_at).isoformat(),
            "endsAt": utc(item.ends_at).isoformat(),
            "bookedCount": await active_booking_count(session, item.id),
            "customized": bool(item.series_customized),
            "conflicts": [],
        }
        for item in scope
    ]
    proposal = SeriesChangeProposal(
        series_id=series.id,
        from_class_id=scope[0].id,
        kind="cancel",
        changes={"reason": reason.strip()},
        items=items,
        status="pending_confirmation",
        proposed_by_user_id=proposer_id,
        idempotency_key=idempotency_key,
    )
    session.add(proposal)
    await session.flush()
    return proposal


async def load_proposal(
    session: AsyncSession, series_id: UUID, proposal_id: UUID
) -> SeriesChangeProposal:
    """The proposal if it belongs to the series, else 404."""
    proposal = await session.get(SeriesChangeProposal, proposal_id)
    if proposal is None or proposal.series_id != series_id:
        raise BookingError("Series change proposal not found", 404)
    return proposal


async def confirm_series_proposal(
    session: AsyncSession,
    proposal: SeriesChangeProposal,
    confirmer_id: UUID,
    now: datetime | None = None,
) -> SeriesChangeProposal:
    """Apply a pending proposal to every class in it, or to none.

    A confirmed proposal is returned as is (confirming twice is a no-op). When any class has
    changed, started, or left the scheduled state since the proposal, the proposal becomes
    ``rejected`` and 412 ``series.changed_since_proposal`` is raised; the caller commits so
    the rejection is kept while nothing else is.
    """
    if proposal.status == "confirmed":
        return proposal
    current_time = now or datetime.now(UTC)
    locked = [await lock_class(session, UUID(entry["classId"])) for entry in proposal.items]
    changed = [
        entry
        for entry, item in zip(proposal.items, locked, strict=True)
        if item.version != entry["version"]
        or item.status != "scheduled"
        or utc(item.starts_at) <= current_time
    ]
    if proposal.status != "pending_confirmation" or changed:
        proposal.status = "rejected"
        raise PlanningProblem(
            412,
            "series.changed_since_proposal",
            None,
            "A class changed after this proposal; review the change again",
            items=[
                {
                    "position": entry["position"],
                    "startsAt": entry["startsAt"],
                    "code": "series.changed_since_proposal",
                }
                for entry in changed
            ],
        )
    if proposal.kind == "cancel":
        key = _cancel_key_prefix(proposal.idempotency_key or str(proposal.id))
        for item in locked:
            await cancel_class(
                session,
                class_id=item.id,
                initiator_id=confirmer_id,
                reason=proposal.changes["reason"],
                idempotency_key=f"{key}:{item.id}",
                now=current_time,
            )
    else:
        await _apply_change(session, proposal, locked, current_time)
    proposal.status = "confirmed"
    proposal.confirmed_by_user_id = confirmer_id
    await session.flush()
    return proposal


async def _apply_change(
    session: AsyncSession,
    proposal: SeriesChangeProposal,
    classes: list[ClassSession],
    now: datetime,
) -> None:
    stored = proposal.changes
    class_changes = {key: value for key, value in stored.items() if key not in RULE_FIELDS}
    for key in ("teacherId", "levelId", "locationId"):
        if class_changes.get(key) is not None:
            class_changes[key] = UUID(class_changes[key])
    rule_change = any(key in stored for key in RULE_FIELDS)
    for entry, item in zip(proposal.items, classes, strict=True):
        changes = dict(class_changes)
        if rule_change:
            changes["startsAt"] = datetime.fromisoformat(entry["startsAt"])
            changes["endsAt"] = datetime.fromisoformat(entry["endsAt"])
        if "capacity" in changes and changes["capacity"] < await used_capacity(
            session, item.id, now
        ):
            raise _capacity_below_reservations()
        await _apply(session, item, changes, now)
        item.series_customized = False
    if rule_change:
        proposal.new_series_id = await _split(session, proposal, classes)
    await session.flush()


async def _split(
    session: AsyncSession, proposal: SeriesChangeProposal, classes: list[ClassSession]
) -> UUID | None:
    """Give the changed classes a rule of their own; returns the new series' ID, if any.

    Every class from the first changed position onwards moves (cancelled ones included, with
    their times untouched) and is renumbered from 1. When the change starts at the first
    class, nothing stays behind and the series' own rule is updated instead.
    """
    series = await session.get(ClassSeries, proposal.series_id)
    stored = proposal.changes
    weekday = stored.get("weekday", series.weekday)
    start = time.fromisoformat(stored["startTime"]) if "startTime" in stored else None
    start = start or series.local_start_time
    duration = stored.get("durationMinutes", series.duration_minutes)
    first_position = min(item.series_position for item in classes)
    if first_position == 1:
        series.weekday, series.local_start_time, series.duration_minutes = (
            weekday,
            start,
            duration,
        )
        return None
    moving = (
        await session.scalars(
            select(ClassSession)
            .where(
                ClassSession.series_id == series.id,
                ClassSession.series_position >= first_position,
            )
            .order_by(ClassSession.series_position)
        )
    ).all()
    split = ClassSeries(
        weekday=weekday,
        local_start_time=start,
        duration_minutes=duration,
        timezone=series.timezone,
        class_count=len(moving),
        created_by_user_id=proposal.proposed_by_user_id,
        idempotency_key=f"split:{proposal.id}",
        split_from_series_id=series.id,
    )
    session.add(split)
    await session.flush()
    for position, item in enumerate(moving, start=1):
        item.series_id, item.series_position = split.id, position
    series.class_count = first_position - 1
    return split.id


def _rescheduled_times(
    series: ClassSeries, scope: list[ClassSession], changes: dict[str, Any], now: datetime
) -> dict[UUID, tuple[datetime, datetime]]:
    """New UTC times per class for a rule change, computed in wall time (research §7).

    Each class keeps its studio-local week and takes the new weekday, start, and duration.
    """
    if not any(key in changes for key in RULE_FIELDS):
        return {}
    zone = ZoneInfo(series.timezone)
    weekday = changes.get("weekday", series.weekday)
    start = changes.get("startTime", series.local_start_time)
    duration = changes.get("durationMinutes", series.duration_minutes)
    occurrences: list[Occurrence] = []
    for item in scope:
        local = utc(item.starts_at).astimezone(zone).date()
        day = local + timedelta(days=weekday - local.isoweekday())
        (occurrence,) = _occurrences(day, start, duration, 1, series.timezone)
        occurrences.append(
            Occurrence(
                item.series_position,
                occurrence.local_date,
                occurrence.starts_at,
                occurrence.ends_at,
                occurrence.nonexistent,
            )
        )
    _refuse_nonexistent(occurrences)
    _refuse_past(occurrences, now)
    return {
        item.id: (occurrence.starts_at, occurrence.ends_at)
        for item, occurrence in zip(scope, occurrences, strict=True)
    }


async def _attach_conflicts(session: AsyncSession, items: list[dict[str, Any]]) -> None:
    """Add conflict snapshots to each proposal item, ignoring the classes in scope."""
    in_scope = [UUID(entry["classId"]) for entry in items]
    groups: dict[tuple[str, str | None], list[dict[str, Any]]] = {}
    for entry in items:
        groups.setdefault((entry["teacherId"], entry["locationId"]), []).append(entry)
    for (teacher_id, location_id), entries in groups.items():
        found = await find_conflicts(
            session,
            [
                (datetime.fromisoformat(e["startsAt"]), datetime.fromisoformat(e["endsAt"]))
                for e in entries
            ],
            UUID(teacher_id),
            UUID(location_id) if location_id else None,
            in_scope,
        )
        for entry, conflicts in zip(entries, found, strict=True):
            entry["conflicts"] = [conflict_snapshot(c) for c in conflicts]


def _location_after(item: ClassSession, changes: dict[str, Any]) -> str | None:
    location_id = changes["locationId"] if "locationId" in changes else item.location_id
    return str(location_id) if location_id else None


def _occurrences(
    first_date: date, start_time: time, duration_minutes: int, count: int, timezone: str
) -> list[Occurrence]:
    zone = ZoneInfo(timezone)
    occurrences = []
    for index in range(count):
        day = first_date + timedelta(weeks=index)
        local = datetime.combine(day, start_time, tzinfo=zone)  # fold=0: first occurrence
        starts_at = local.astimezone(UTC)
        # A wall time in the spring-forward gap does not survive the UTC round trip.
        nonexistent = starts_at.astimezone(zone).replace(tzinfo=None) != local.replace(tzinfo=None)
        occurrences.append(
            Occurrence(
                index + 1,
                day,
                starts_at,
                starts_at + timedelta(minutes=duration_minutes),
                nonexistent,
            )
        )
    return occurrences


def _problems(occurrence: Occurrence, now: datetime) -> list[str]:
    problems = []
    if occurrence.nonexistent:
        problems.append("series.nonexistent_local_time")
    if occurrence.starts_at <= now:
        problems.append("class.start_in_past")
    return problems


def _require_count(count: int) -> None:
    if not MIN_SERIES_COUNT <= count <= MAX_SERIES_COUNT:
        raise PlanningProblem(
            422, "series.count_out_of_range", "count", "A series has 2 to 52 classes"
        )


def _refuse_nonexistent(occurrences: list[Occurrence]) -> None:
    gaps = [item for item in occurrences if item.nonexistent]
    if gaps:
        code = "series.nonexistent_local_time"
        raise PlanningProblem(
            422,
            code,
            "startsAt",
            "This time does not exist on some dates (daylight saving change)",
            items=[_occurrence_item(item, code) for item in gaps],
        )


def _refuse_past(occurrences: list[Occurrence], now: datetime) -> None:
    past = [item for item in occurrences if item.starts_at <= now]
    if past:
        code = "class.start_in_past"
        raise PlanningProblem(
            422,
            code,
            "startsAt",
            "Classes must be scheduled in the future",
            items=[_occurrence_item(item, code) for item in past],
        )


def _occurrence_item(occurrence: Occurrence, code: str) -> dict[str, Any]:
    return {
        "position": occurrence.position,
        "startsAt": occurrence.starts_at.isoformat(),
        "code": code,
    }


def _problem_item(item: ClassSession, code: str) -> dict[str, Any]:
    return {
        "position": item.series_position,
        "startsAt": utc(item.starts_at).isoformat(),
        "code": code,
    }


def _serializable(changes: dict[str, Any]) -> dict[str, Any]:
    return {
        key: (
            value.strftime("%H:%M")
            if isinstance(value, time)
            else str(value)
            if isinstance(value, UUID)
            else value
        )
        for key, value in changes.items()
    }


def _cancel_key_prefix(key: str) -> str:
    """Keep ``"{key}:{classId}"`` within the cancellation key column."""
    if len(key) <= _MAX_CANCEL_KEY_PREFIX:
        return key
    return hashlib.sha256(key.encode()).hexdigest()


async def _series_classes(session: AsyncSession, series_id: UUID) -> list[ClassSession]:
    return list(
        (
            await session.scalars(
                select(ClassSession)
                .where(ClassSession.series_id == series_id)
                .order_by(ClassSession.series_position)
            )
        ).all()
    )


async def _studio_timezone(session: AsyncSession) -> str:
    timezone = await session.scalar(select(Studio.timezone))
    if timezone is None:
        raise BookingError("Studio is not configured", 503)
    return timezone
