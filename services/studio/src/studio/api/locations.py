"""Studio locations (feature 004, FR-029): the list teachers pick from in the scheduling form,
and the owner's editor (add, rename, reorder, deactivate, reactivate, and delete when no class
ever used the location).

Editing requires the owner role with a recent multi-factor sign-in (``MANAGE_STUDIO``).
Deleting (feature 007, FR-060 to FR-063) is refused with 409 ``location_in_use`` when any class
or series uses the location, is audited as ``location.deleted``, and emits no event.
Renaming a location changes how every class shows it but is not a class change, so booked
students are not notified.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, HTTPException, Request, Response, status
from iris_security.authorization import Action
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from studio.api.bookings import Session
from studio.api.errors import PlanningProblem
from studio.api.planning_log import log_planning
from studio.api.support_actions import Audit
from studio.domain.locations import (
    clean_location_name,
    delete_location,
    in_use_problem,
    location_name_key,
    location_usage,
)
from studio.identity_directory import AuditUnavailable
from studio.models import ClassSession, Location
from studio.observability import location_deletions
from studio.security.teacher import Teacher, authorize

router = APIRouter(tags=["Classes and bookings"])


def location_response(location: Location) -> dict[str, Any]:
    return {
        "id": str(location.id),
        "name": location.name,
        "status": location.status,
        "position": location.position,
    }


@router.get("/locations", operation_id="listLocations")
async def list_locations(principal: Teacher, session: Session) -> dict[str, list[dict[str, Any]]]:
    """Active locations, plus inactive ones still used by an upcoming scheduled class."""
    # Any active owner or professor with a recent multi-factor sign-in may read the list.
    await authorize(
        session,
        principal,
        own_action=Action.READ_ASSIGNED_CLASS,
        owner_action=Action.MANAGE_ALL_CLASSES,
        assigned_teacher_id=principal.user_id,
    )
    in_use = select(ClassSession.location_id).where(
        ClassSession.status == "scheduled",
        ClassSession.starts_at >= datetime.now(UTC),
        ClassSession.location_id.is_not(None),
    )
    locations = await session.scalars(
        select(Location)
        .where(or_(Location.status == "active", Location.id.in_(in_use)))
        .order_by(Location.position, Location.name)
    )
    return {"items": [location_response(location) for location in locations]}


class LocationInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: Annotated[str, Field(max_length=80)]


class LocationPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: Annotated[str | None, Field(max_length=80)] = None
    status: Literal["active", "inactive"] | None = None


class LocationOrder(BaseModel):
    model_config = ConfigDict(extra="forbid")

    locationIds: Annotated[list[UUID], Field(min_length=1)]  # noqa: N815


async def _require_owner(session: AsyncSession, principal) -> None:
    await authorize(
        session, principal, own_action=Action.MANAGE_STUDIO, owner_action=Action.MANAGE_STUDIO
    )


async def _checked_name(session: AsyncSession, raw: str, exclude: UUID | None = None) -> str:
    """The cleaned name, refused when empty or already used (ignoring case and spacing)."""
    name = clean_location_name(raw)
    if not name:
        raise PlanningProblem(422, "location.name_required", "name", "Enter a location name")
    statement = select(Location.id).where(Location.name_key == location_name_key(name))
    if exclude is not None:
        statement = statement.where(Location.id != exclude)
    if await session.scalar(statement) is not None:
        raise PlanningProblem(
            422, "location.name_taken", "name", "Another location already has this name"
        )
    return name


@router.get("/admin/locations", operation_id="listAdminLocations")
async def list_admin_locations(
    principal: Teacher, session: Session
) -> dict[str, list[dict[str, Any]]]:
    """Every location, active and inactive, in display order."""
    await _require_owner(session, principal)
    locations = await session.scalars(select(Location).order_by(Location.position, Location.name))
    return {"items": [location_response(location) for location in locations]}


@router.post("/admin/locations", operation_id="createLocation", status_code=status.HTTP_201_CREATED)
async def create_location(
    body: LocationInput, request: Request, principal: Teacher, session: Session
) -> dict[str, Any]:
    """Add an active location at the end of the list."""
    await _require_owner(session, principal)
    name = await _checked_name(session, body.name)
    last = await session.scalar(select(func.max(Location.position)))
    location = Location(
        name=name, name_key=location_name_key(name), status="active", position=(last or 0) + 1
    )
    session.add(location)
    await session.commit()
    log_planning("planning.location.changed", request, principal, action="create")
    return location_response(location)


@router.patch("/admin/locations/{location_id}", operation_id="updateLocation")
async def update_location(
    location_id: UUID,
    body: LocationPatch,
    request: Request,
    principal: Teacher,
    session: Session,
) -> dict[str, Any]:
    """Rename, deactivate, or reactivate a location."""
    await _require_owner(session, principal)
    if body.name is None and body.status is None:
        raise HTTPException(422, "Provide at least one change")
    location = await session.get(Location, location_id)
    if location is None:
        raise HTTPException(404, "Location not found")
    actions: list[str] = []
    if body.name is not None:
        location.name = await _checked_name(session, body.name, exclude=location_id)
        location.name_key = location_name_key(location.name)
        actions.append("rename")
    if body.status is not None and body.status != location.status:
        location.status = body.status
        actions.append("deactivate" if body.status == "inactive" else "reactivate")
    await session.commit()
    await session.refresh(location)
    log_planning(
        "planning.location.changed", request, principal, action="+".join(actions) or "none"
    )
    return location_response(location)


@router.put(
    "/admin/locations/order",
    operation_id="reorderLocations",
    status_code=status.HTTP_204_NO_CONTENT,
)
async def reorder_locations(
    body: LocationOrder, request: Request, principal: Teacher, session: Session
) -> Response:
    """Set the display order; every location must appear exactly once."""
    await _require_owner(session, principal)
    locations = {location.id: location for location in await session.scalars(select(Location))}
    if len(body.locationIds) != len(set(body.locationIds)) or set(body.locationIds) != set(
        locations
    ):
        raise HTTPException(422, "List every location exactly once")
    for position, location_id in enumerate(body.locationIds, start=1):
        locations[location_id].position = position
    await session.commit()
    log_planning("planning.location.changed", request, principal, action="reorder")
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.delete(
    "/admin/locations/{location_id}",
    operation_id="deleteLocation",
    status_code=status.HTTP_204_NO_CONTENT,
)
async def delete_admin_location(
    location_id: UUID, request: Request, principal: Teacher, session: Session, audit: Audit
) -> Response:
    """Delete a never-used location (no ``If-Match``: the in-use check runs in this transaction)."""
    try:
        await _require_owner(session, principal)
    except HTTPException:
        location_deletions.labels(outcome="denied").inc()
        raise
    location = await session.get(Location, location_id)
    if location is None:
        raise HTTPException(404, "Location not found")
    name = location.name
    try:
        try:
            await delete_location(session, location)
        except PlanningProblem:
            await session.rollback()
            location_deletions.labels(outcome="in_use").inc()
            raise
        await audit.record_audit(
            "location.deleted",
            actor_id=principal.user_id,
            request_id=str(getattr(request.state, "request_id", "") or "unknown"),
            metadata={"locationId": str(location_id), "name": name},
        )
        await session.commit()
    except AuditUnavailable:
        await session.rollback()
        raise HTTPException(
            503, "The deletion could not be recorded in the audit trail; nothing was changed"
        ) from None
    except IntegrityError:
        # PostgreSQL: a class created on the location meanwhile blocks the delete (FR-061).
        await session.rollback()
        classes, series = await location_usage(session, location_id)
        location_deletions.labels(outcome="in_use").inc()
        raise in_use_problem(classes, series) from None
    location_deletions.labels(outcome="deleted").inc()
    log_planning("planning.location.changed", request, principal, action="delete")
    return Response(status_code=status.HTTP_204_NO_CONTENT)
