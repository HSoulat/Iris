"""Scheduling conflicts (feature 004, FR-017, FR-026): overlaps by teacher or by location.

Conflicts are warnings, never errors: the form shows them and the teacher may still schedule.
Two classes overlap when ``starts_at < other.ends_at AND ends_at > other.starts_at``, so
back-to-back classes (one ends when the next starts) do not conflict. Only scheduled classes
count; cancelled, completed and archived ones are ignored.
"""

from __future__ import annotations

from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any
from uuid import UUID

from sqlalchemy import and_, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from studio.domain.bookings import utc
from studio.models import ClassSession


@dataclass
class Conflict:
    """One existing class overlapping a requested interval, with every reason it conflicts."""

    item: ClassSession
    reasons: set[str] = field(default_factory=set)


async def find_conflicts(
    session: AsyncSession,
    intervals: Sequence[tuple[datetime, datetime]],
    teacher_id: UUID,
    location_id: UUID | None,
    exclude_ids: Iterable[UUID] = (),
) -> list[list[Conflict]]:
    """Return, for each interval in order, the scheduled classes it overlaps.

    One query per reason covers every interval (the ``(teacher_user_id, starts_at)`` and
    ``(location_id, starts_at)`` indexes serve them). A class without a location never has a
    location conflict.
    """
    if not intervals:
        return []
    spans = [(utc(start), utc(end)) for start, end in intervals]
    excluded = set(exclude_ids)
    overlap = or_(
        *(and_(ClassSession.starts_at < end, ClassSession.ends_at > start) for start, end in spans)
    )
    reasons: list[tuple[str, object]] = [("teacher", ClassSession.teacher_user_id == teacher_id)]
    if location_id is not None:
        reasons.append(("location", ClassSession.location_id == location_id))

    found: dict[str, list[ClassSession]] = {}
    for reason, condition in reasons:
        statement = select(ClassSession).where(
            ClassSession.status == "scheduled", condition, overlap
        )
        if excluded:
            statement = statement.where(ClassSession.id.not_in(excluded))
        found[reason] = list((await session.scalars(statement)).all())

    results: list[list[Conflict]] = []
    for start, end in spans:
        by_class: dict[UUID, Conflict] = {}
        for reason, items in found.items():
            for item in items:
                if utc(item.starts_at) < end and utc(item.ends_at) > start:
                    by_class.setdefault(item.id, Conflict(item)).reasons.add(reason)
        results.append(sorted(by_class.values(), key=lambda c: (utc(c.item.starts_at), c.item.id)))
    return results


def conflict_snapshot(conflict: Conflict) -> dict[str, Any]:
    """A JSON-safe copy of a conflict, kept in series previews and proposals.

    It holds every detail; the API decides what each viewer may see (research §5).
    """
    item = conflict.item
    return {
        "classId": str(item.id),
        "teacherId": str(item.teacher_user_id),
        "reasons": sorted(conflict.reasons, key=("teacher", "location").index),
        "startsAt": utc(item.starts_at).isoformat(),
        "endsAt": utc(item.ends_at).isoformat(),
        "locationId": str(item.location_id) if item.location_id else None,
        "title": item.title,
        "titleEn": item.title_en,
    }
