"""Weekly class series routes (feature 004, US4): preview, create, change, cancel, confirm.

Creating a series is authorized like ``createClass``. Changing or cancelling "this and
following classes" requires the right to manage **every** class in scope (owner, or the
professor assigned to each one); otherwise the request is refused with 403
``series.scope_not_allowed`` and nothing changes. Every route needs a recent multi-factor
sign-in, through the shared policy. Domain rules live in ``studio.domain.class_series``.
"""

from __future__ import annotations

from datetime import date, datetime, time
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, HTTPException, Request, status
from iris_security.authorization import Action, Principal
from pydantic import BaseModel, ConfigDict, Field

from studio.api.bookings import IdempotencyKey, Session
from studio.api.class_admin import (
    Directory,
    _require_active_teacher,
    _require_allowed_teacher,
    admin_class_responses,
    render_conflicts,
)
from studio.api.class_levels import require_active_level
from studio.api.errors import PlanningProblem
from studio.api.planning_log import log_planning
from studio.api.public_catalog import _iso
from studio.domain.bookings import BookingError
from studio.domain.class_series import (
    cancel_replay,
    confirm_series_proposal,
    create_series,
    load_proposal,
    preview_series,
    propose_series_cancel,
    propose_series_change,
    series_scope,
)
from studio.domain.locations import require_active_location
from studio.models import ClassSeries, ClassSession, SeriesChangeProposal
from studio.security.teacher import Teacher, authorize

router = APIRouter(tags=["Classes and bookings"])

# 5-minute steps of studio wall-clock time, "00:00" to "23:55".
StartTime = Annotated[str, Field(pattern=r"^([01][0-9]|2[0-3]):[0-5][05]$")]
Weekday = Annotated[int, Field(ge=1, le=7)]
Duration = Annotated[int, Field(ge=5, le=720)]


class ClassSeriesInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: Annotated[str, Field(min_length=1, max_length=200)]
    titleEn: Annotated[str | None, Field(max_length=200)] = None  # noqa: N815
    description: Annotated[str, Field(max_length=5000)] = ""
    descriptionEn: Annotated[str | None, Field(max_length=5000)] = None  # noqa: N815
    levelId: UUID | None = None  # noqa: N815
    teacherId: UUID | None = None  # noqa: N815
    locationId: UUID | None = None  # noqa: N815
    capacity: Annotated[int, Field(ge=1, le=10_000)]
    priceMinor: Annotated[int, Field(ge=0)] = 0  # noqa: N815
    firstDate: date  # noqa: N815
    startTime: StartTime  # noqa: N815
    durationMinutes: Duration  # noqa: N815
    # The 2–52 range is checked in the domain so it gets ``series.count_out_of_range``.
    count: int


class SeriesChanges(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: Annotated[str | None, Field(min_length=1, max_length=200)] = None
    titleEn: Annotated[str | None, Field(max_length=200)] = None  # noqa: N815
    description: Annotated[str | None, Field(max_length=5000)] = None
    descriptionEn: Annotated[str | None, Field(max_length=5000)] = None  # noqa: N815
    levelId: UUID | None = None  # noqa: N815
    teacherId: UUID | None = None  # noqa: N815
    locationId: UUID | None = None  # noqa: N815
    capacity: Annotated[int | None, Field(ge=1, le=10_000)] = None
    priceMinor: Annotated[int | None, Field(ge=0)] = None  # noqa: N815
    weekday: Weekday | None = None
    startTime: StartTime | None = None  # noqa: N815
    durationMinutes: Duration | None = None  # noqa: N815


class SeriesChangeInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    fromClassId: UUID  # noqa: N815
    fromClassVersion: Annotated[int, Field(ge=1)]  # noqa: N815
    changes: SeriesChanges


class SeriesCancelInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    fromClassId: UUID  # noqa: N815
    fromClassVersion: Annotated[int, Field(ge=1)]  # noqa: N815
    reason: Annotated[str, Field(min_length=1, max_length=500)]
    acknowledgeAffectedStudents: Literal[True]  # noqa: N815


@router.post("/class-series/preview", operation_id="previewClassSeries")
async def preview_class_series(
    body: ClassSeriesInput, principal: Teacher, session: Session, directory: Directory
) -> dict[str, Any]:
    """Dates, per-date problem codes, and conflicts of a series; nothing is created."""
    data = await _checked_series_input(session, principal, directory, body)
    try:
        timezone, dates = await preview_series(session, data, data["teacherId"])
    except BookingError as error:
        raise HTTPException(error.status_code, error.detail) from None
    rendered = await render_conflicts(
        session, directory, principal, [conflicts for _item, _problems, conflicts in dates]
    )
    return {
        "timezone": timezone,
        "items": [
            {
                "position": item.position,
                "startsAt": _iso(item.starts_at),
                "endsAt": _iso(item.ends_at),
                "problems": problems,
                "conflicts": conflicts,
            }
            for (item, problems, _snapshots), conflicts in zip(dates, rendered, strict=True)
        ],
    }


@router.post("/class-series", operation_id="createClassSeries", status_code=status.HTTP_201_CREATED)
async def create_class_series(
    body: ClassSeriesInput,
    request: Request,
    principal: Teacher,
    session: Session,
    directory: Directory,
    idempotency_key: IdempotencyKey,
) -> dict[str, Any]:
    """Create the series and its classes atomically; a retry with the same key replays."""
    data = await _checked_series_input(session, principal, directory, body)
    try:
        series, classes = await create_series(session, principal.user_id, data, idempotency_key)
        await session.commit()
    except BookingError as error:
        await session.rollback()
        raise HTTPException(error.status_code, error.detail) from None
    except PlanningProblem:
        await session.rollback()
        raise
    log_planning("planning.series.created", request, principal, class_count=len(classes))
    return {
        "series": series_response(series),
        "classes": await admin_class_responses(session, directory, classes),
    }


@router.post(
    "/class-series/{series_id}/change-proposals",
    operation_id="proposeSeriesChange",
    status_code=status.HTTP_201_CREATED,
)
async def propose_class_series_change(
    series_id: UUID,
    body: SeriesChangeInput,
    request: Request,
    principal: Teacher,
    session: Session,
    directory: Directory,
) -> dict[str, Any]:
    """Review a "this and following classes" change; nothing changes until confirmation."""
    changes = body.changes.model_dump(exclude_unset=True, exclude_none=True)
    for field in ("titleEn", "descriptionEn"):
        if field in body.changes.model_fields_set and not getattr(body.changes, field):
            changes[field] = None
    if "locationId" in body.changes.model_fields_set and body.changes.locationId is None:
        changes["locationId"] = None
    if not changes:
        raise HTTPException(422, "Provide at least one change")
    if "startTime" in changes:
        changes["startTime"] = time.fromisoformat(changes["startTime"])
    await _require_teacher_role(session, principal)
    try:
        series, scope = await series_scope(
            session, series_id, body.fromClassId, body.fromClassVersion
        )
    except BookingError as error:
        raise HTTPException(error.status_code, error.detail) from None
    await _authorize_scope(session, principal, scope)
    if "levelId" in changes:
        await require_active_level(session, changes["levelId"])
    if changes.get("locationId") is not None:
        await require_active_location(session, changes["locationId"])
    if "teacherId" in changes:
        _require_allowed_teacher(principal, changes["teacherId"])
        await _require_active_teacher(session, directory, changes["teacherId"])
    proposal = await propose_series_change(session, series, scope, changes, principal.user_id)
    await session.commit()
    _log_proposal(request, principal, proposal)
    return await proposal_response(session, directory, principal, proposal)


@router.post(
    "/class-series/{series_id}/cancel",
    operation_id="proposeSeriesCancel",
    status_code=status.HTTP_201_CREATED,
)
async def propose_class_series_cancel(
    series_id: UUID,
    body: SeriesCancelInput,
    request: Request,
    principal: Teacher,
    session: Session,
    directory: Directory,
    idempotency_key: IdempotencyKey,
) -> dict[str, Any]:
    """Review cancelling this and following classes; confirm with ``confirmSeriesChange``."""
    await _require_teacher_role(session, principal)
    replay = await cancel_replay(session, series_id, principal.user_id, idempotency_key)
    if replay is not None:
        return await proposal_response(session, directory, principal, replay)
    try:
        series, scope = await series_scope(
            session, series_id, body.fromClassId, body.fromClassVersion
        )
    except BookingError as error:
        raise HTTPException(error.status_code, error.detail) from None
    await _authorize_scope(session, principal, scope)
    proposal = await propose_series_cancel(
        session, series, scope, body.reason, idempotency_key, principal.user_id
    )
    await session.commit()
    _log_proposal(request, principal, proposal)
    return await proposal_response(session, directory, principal, proposal)


@router.post(
    "/class-series/{series_id}/change-proposals/{proposal_id}/confirm",
    operation_id="confirmSeriesChange",
)
async def confirm_class_series_change(
    series_id: UUID,
    proposal_id: UUID,
    request: Request,
    principal: Teacher,
    session: Session,
    directory: Directory,
) -> dict[str, Any]:
    """Apply a change or cancel proposal to all its classes, or to none (412)."""
    await _require_teacher_role(session, principal)
    try:
        proposal = await load_proposal(session, series_id, proposal_id)
    except BookingError as error:
        raise HTTPException(error.status_code, error.detail) from None
    classes = [await session.get(ClassSession, UUID(e["classId"])) for e in proposal.items]
    await _authorize_scope(session, principal, [item for item in classes if item is not None])
    try:
        await confirm_series_proposal(session, proposal, principal.user_id)
        await session.commit()
    except PlanningProblem as problem:
        await session.commit()  # Keep the rejected proposal; nothing else was applied.
        log_planning(
            "planning.series.proposal.confirmed",
            request,
            principal,
            kind=proposal.kind,
            outcome="rejected",
        )
        raise problem from None
    except BookingError as error:
        await session.rollback()
        raise HTTPException(error.status_code, error.detail) from None
    log_planning(
        "planning.series.proposal.confirmed",
        request,
        principal,
        kind=proposal.kind,
        outcome=proposal.status,
        scope_size=len(proposal.items),
    )
    return await proposal_response(session, directory, principal, proposal)


def series_response(series: ClassSeries) -> dict[str, Any]:
    return {
        "id": str(series.id),
        "weekday": series.weekday,
        "startTime": series.local_start_time.strftime("%H:%M"),
        "durationMinutes": series.duration_minutes,
        "timezone": series.timezone,
        "classCount": series.class_count,
    }


async def proposal_response(
    session, directory, principal: Principal, proposal: SeriesChangeProposal
) -> dict[str, Any]:
    """``SeriesChangeProposal``: affected classes with conflicts disclosed per viewer."""
    conflicts = await render_conflicts(
        session, directory, principal, [entry.get("conflicts", []) for entry in proposal.items]
    )
    return {
        "id": str(proposal.id),
        "seriesId": str(proposal.series_id),
        "kind": proposal.kind,
        "status": proposal.status,
        "affectedBookingCount": sum(entry["bookedCount"] for entry in proposal.items),
        "overwritesCustomizedCount": sum(1 for entry in proposal.items if entry["customized"]),
        "items": [
            {
                "classId": entry["classId"],
                "position": entry["position"],
                "startsAt": _iso(datetime.fromisoformat(entry["startsAt"])),
                "endsAt": _iso(datetime.fromisoformat(entry["endsAt"])),
                "bookedCount": entry["bookedCount"],
                "customized": entry["customized"],
                "conflicts": entry_conflicts,
            }
            for entry, entry_conflicts in zip(proposal.items, conflicts, strict=True)
        ],
        "newSeriesId": str(proposal.new_series_id) if proposal.new_series_id else None,
    }


async def _checked_series_input(
    session, principal: Principal, directory, body: ClassSeriesInput
) -> dict[str, Any]:
    """The same checks as ``createClass``, then the domain's input dictionary."""
    teacher_id = body.teacherId or principal.user_id
    _require_allowed_teacher(principal, teacher_id)
    await authorize(
        session,
        principal,
        own_action=Action.MANAGE_ASSIGNED_CLASS,
        owner_action=Action.MANAGE_ALL_CLASSES,
        assigned_teacher_id=teacher_id,
    )
    await _require_active_teacher(session, directory, teacher_id)
    if body.levelId is not None:
        await require_active_level(session, body.levelId)
    if body.locationId is not None:
        await require_active_location(session, body.locationId)
    return {
        **body.model_dump(),
        "teacherId": teacher_id,
        "startTime": time.fromisoformat(body.startTime),
    }


async def _require_teacher_role(session, principal: Principal) -> None:
    """Role and recent multi-factor sign-in first, so they keep the generic 403."""
    await authorize(
        session,
        principal,
        own_action=Action.MANAGE_ASSIGNED_CLASS,
        owner_action=Action.MANAGE_ALL_CLASSES,
        assigned_teacher_id=principal.user_id,
    )


async def _authorize_scope(session, principal: Principal, classes: list[ClassSession]) -> None:
    """Every class in scope must be manageable by the caller, or nothing happens."""
    for item in classes:
        try:
            await authorize(
                session,
                principal,
                own_action=Action.MANAGE_ASSIGNED_CLASS,
                owner_action=Action.MANAGE_ALL_CLASSES,
                assigned_teacher_id=item.teacher_user_id,
            )
        except HTTPException:
            raise PlanningProblem(
                403,
                "series.scope_not_allowed",
                None,
                "You may only change series classes assigned to you",
            ) from None


def _log_proposal(request: Request, principal: Principal, proposal: SeriesChangeProposal) -> None:
    log_planning(
        "planning.series.proposal.created",
        request,
        principal,
        kind=proposal.kind,
        scope_size=len(proposal.items),
        booked_count=sum(entry["bookedCount"] for entry in proposal.items),
    )
