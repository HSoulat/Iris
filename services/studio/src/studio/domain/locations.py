"""Studio location rules (feature 004, FR-029): name normalisation and active checks; and
the guarded delete of a never-used location (feature 007, FR-061, FR-063)."""

from __future__ import annotations

import re
from collections.abc import Iterable
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from studio.api.errors import PlanningProblem
from studio.models import ClassSession, Location

_SPACES = re.compile(r"\s+")


def clean_location_name(name: str) -> str:
    """Trim and collapse inner whitespace: "  Salle   1 " → "Salle 1"."""
    return _SPACES.sub(" ", name).strip()


def location_name_key(name: str) -> str:
    """The uniqueness key: the cleaned name, lower-cased ("Salle  1 " → "salle 1")."""
    return clean_location_name(name).lower()


async def require_active_location(session: AsyncSession, location_id: UUID) -> Location:
    """A class may only be given an active location; anything else is 422."""
    location = await session.get(Location, location_id)
    if location is None or location.status != "active":
        raise PlanningProblem(
            422, "class.location_inactive", "locationId", "Choose an active location"
        )
    return location


async def location_names(session: AsyncSession, ids: Iterable[UUID | None]) -> dict[UUID, str]:
    """Display names by location ID, loaded in one query for a list of classes."""
    wanted = {location_id for location_id in ids if location_id is not None}
    if not wanted:
        return {}
    rows = await session.execute(select(Location.id, Location.name).where(Location.id.in_(wanted)))
    return {location_id: name for location_id, name in rows.all()}


async def location_usage(session: AsyncSession, location_id: UUID) -> tuple[int, int]:
    """Classes in any status on a location, and the distinct recurring series among them."""
    row = (
        await session.execute(
            select(
                func.count(ClassSession.id), func.count(func.distinct(ClassSession.series_id))
            ).where(ClassSession.location_id == location_id)
        )
    ).one()
    return int(row[0]), int(row[1])


def in_use_problem(classes: int, series: int) -> PlanningProblem:
    """409 ``location_in_use`` carrying ``classCount`` and ``seriesCount``."""
    return PlanningProblem(
        409,
        "location_in_use",
        None,
        "This location is used by classes; deactivate it instead",
        extension={"classCount": classes, "seriesCount": series},
    )


async def delete_location(session: AsyncSession, location: Location) -> None:
    """Delete a location no class has used and re-pack the others to positions 1..n.

    Raises 409 ``location_in_use`` when any class, in any status, references it. Flushes but
    does not commit: the caller audits and commits.
    """
    classes, series = await location_usage(session, location.id)
    if classes:
        raise in_use_problem(classes, series)
    await session.delete(location)
    await session.flush()
    remaining = await session.scalars(select(Location).order_by(Location.position, Location.name))
    for position, other in enumerate(remaining, start=1):
        other.position = position
