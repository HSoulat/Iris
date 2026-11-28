"""Owner/professor class scheduling, change confirmation, archival, and admin listing."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request, Response, status
from iris_security.authorization import Action
from iris_security.http import require_service
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field
from sqlalchemy import and_, or_, select, update
from sqlalchemy.exc import IntegrityError

from studio.api.bookings import Session
from studio.api.class_levels import require_active_level
from studio.api.errors import PlanningProblem
from studio.api.planning_log import log_planning
from studio.api.public_catalog import (
    _class_response,
    _decode_cursor,
    _encode_cursor,
    _iso,
    _parse_cursor_datetime,
    class_responses,
)
from studio.domain.bookings import BookingError, capacity_counts
from studio.domain.class_admin import (
    archive_class,
    cancel_unbooked_classes,
    confirm_change,
    create_class,
    teacher_future_classes,
    update_class,
)
from studio.domain.conflicts import conflict_snapshot, find_conflicts
from studio.domain.listing import PAGE_SIZE, PageSize, SearchText, prefix_match
from studio.domain.locations import location_names, require_active_location
from studio.domain.presentation import localized
from studio.identity_directory import (
    IdentityDirectory,
    IdentityDirectoryUnavailable,
    get_identity_directory,
)
from studio.models import ClassChangeProposal, ClassSession, ContentPage, NewsPost
from studio.security.teacher import Teacher, authorize, is_owner, studio_id

router = APIRouter(tags=["Classes and bookings"])
# Internal operations are served at the service root, outside the public /api/v1 tree.
internal_router = APIRouter()
Directory = Annotated[IdentityDirectory, Depends(get_identity_directory)]


class ClassInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: Annotated[str, Field(min_length=1, max_length=200)]
    titleEn: Annotated[str | None, Field(max_length=200)] = None  # noqa: N815
    description: Annotated[str, Field(max_length=5000)] = ""
    descriptionEn: Annotated[str | None, Field(max_length=5000)] = None  # noqa: N815
    levelId: UUID | None = None  # noqa: N815
    teacherId: UUID | None = None  # noqa: N815
    startsAt: AwareDatetime  # noqa: N815
    endsAt: AwareDatetime  # noqa: N815
    locationId: UUID | None = None  # noqa: N815  (replaces free-text location, feature 004)
    capacity: Annotated[int, Field(ge=1, le=10_000)]
    priceMinor: Annotated[int, Field(ge=0)] = 0  # noqa: N815


class ClassPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: Annotated[str | None, Field(min_length=1, max_length=200)] = None
    titleEn: Annotated[str | None, Field(max_length=200)] = None  # noqa: N815
    description: Annotated[str | None, Field(max_length=5000)] = None
    descriptionEn: Annotated[str | None, Field(max_length=5000)] = None  # noqa: N815
    levelId: UUID | None = None  # noqa: N815
    teacherId: UUID | None = None  # noqa: N815
    startsAt: AwareDatetime | None = None  # noqa: N815
    endsAt: AwareDatetime | None = None  # noqa: N815
    locationId: UUID | None = None  # noqa: N815
    capacity: Annotated[int | None, Field(ge=1, le=10_000)] = None
    priceMinor: Annotated[int | None, Field(ge=0)] = None  # noqa: N815


@router.post("/classes", operation_id="createClass", status_code=status.HTTP_201_CREATED)
async def create_admin_class(
    body: ClassInput, principal: Teacher, session: Session, directory: Directory
) -> dict[str, Any]:
    """Professors schedule their own classes; the owner may assign any active teacher."""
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
    try:
        item = await create_class(
            session, principal.user_id, {**body.model_dump(), "teacherId": teacher_id}
        )
        await session.commit()
    except BookingError as error:
        await session.rollback()
        raise HTTPException(error.status_code, error.detail) from None
    except IntegrityError:
        # The location was deleted between the check and the insert (feature 007, FR-061).
        await session.rollback()
        raise PlanningProblem(
            422, "class.location_inactive", "locationId", "Choose an active location"
        ) from None
    return await _admin_response(session, directory, item)


@router.patch("/classes/{class_id}", operation_id="updateClass")
async def update_admin_class(
    class_id: UUID,
    body: ClassPatch,
    principal: Teacher,
    session: Session,
    directory: Directory,
    if_match: Annotated[str, Header(alias="If-Match")],
) -> dict[str, Any]:
    """Return the updated class, or a change proposal when booked students are affected."""
    item = await _authorized_class(session, principal, class_id)
    changes = body.model_dump(exclude_unset=True, exclude_none=True)
    # English versions may be cleared explicitly with null or "" (FR-051).
    for field in ("titleEn", "descriptionEn"):
        if field in body.model_fields_set and not getattr(body, field):
            changes[field] = None
    # A class may lose its location with an explicit null (feature 004).
    if "locationId" in body.model_fields_set and body.locationId is None:
        changes["locationId"] = None
    if not changes:
        raise HTTPException(422, "Provide at least one change")
    if "levelId" in changes:
        await require_active_level(session, changes["levelId"])
    if changes.get("locationId") is not None:
        await require_active_location(session, changes["locationId"])
    if "teacherId" in changes:
        _require_allowed_teacher(principal, changes["teacherId"])
        await _require_active_teacher(session, directory, changes["teacherId"])
    try:
        result = await update_class(
            session, class_id, principal.user_id, changes, _version(if_match)
        )
        await session.commit()
    except BookingError as error:
        await session.rollback()
        raise HTTPException(error.status_code, error.detail) from None
    if isinstance(result, ClassChangeProposal):
        return proposal_response(result)
    return await _admin_response(session, directory, item)


@router.post(
    "/classes/{class_id}/change-proposals/{proposal_id}/confirm",
    operation_id="confirmClassChange",
)
async def confirm_class_change(
    class_id: UUID,
    proposal_id: UUID,
    principal: Teacher,
    session: Session,
    directory: Directory,
) -> dict[str, Any]:
    """Apply a reviewed change; affected students are notified via outbox events."""
    await _authorized_class(session, principal, class_id)
    try:
        item = await confirm_change(session, class_id, proposal_id, principal.user_id)
        await session.commit()
    except BookingError as error:
        await session.commit()  # Persist a rejected stale proposal.
        raise HTTPException(error.status_code, error.detail) from None
    return await _admin_response(session, directory, item)


@router.delete(
    "/classes/{class_id}", operation_id="archiveClass", status_code=status.HTTP_204_NO_CONTENT
)
async def archive_admin_class(
    class_id: UUID,
    principal: Teacher,
    session: Session,
    if_match: Annotated[str, Header(alias="If-Match")],
) -> Response:
    await _authorized_class(session, principal, class_id)
    try:
        await archive_class(session, class_id, _version(if_match))
        await session.commit()
    except BookingError as error:
        await session.rollback()
        raise HTTPException(error.status_code, error.detail) from None
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/admin/classes", operation_id="listAdminClasses")
async def list_admin_classes(
    principal: Teacher,
    session: Session,
    directory: Directory,
    from_: Annotated[AwareDatetime, Query(alias="from")],
    to: AwareDatetime,
    mine: bool = False,
    teacher: UUID | None = None,
    level: UUID | None = None,
    location: UUID | None = None,
    include_archived: Annotated[bool, Query(alias="includeArchived")] = False,
    q: SearchText = None,
    status_filter: Annotated[
        Literal["scheduled", "cancelled", "completed", "archived"] | None, Query(alias="status")
    ] = None,
    cursor: str | None = None,
    limit: PageSize = PAGE_SIZE,
) -> dict[str, Any]:
    """Planning: classes starting in ``[from, to)``, ordered by ``startsAt, id`` (feature 004).

    Pages of 50 by default (FR-028). ``q`` is a prefix match on the French or English title;
    ``status`` shows one status (``archived`` implies the archived classes are wanted).

    The owner sees every class (``mine`` keeps their own). A professor only ever sees their
    own classes; asking for another teacher returns an empty page rather than 403 (FR-006).
    Archived classes are hidden unless ``includeArchived``; cancelled ones are listed.
    """
    await authorize(
        session,
        principal,
        own_action=Action.READ_ASSIGNED_CLASS,
        owner_action=Action.MANAGE_ALL_CLASSES,
        assigned_teacher_id=principal.user_id,
    )
    statement = select(ClassSession).where(
        ClassSession.starts_at >= from_, ClassSession.starts_at < to
    )
    if not is_owner(principal) or mine:
        if teacher is not None and teacher != principal.user_id:
            return {"items": [], "page": {"nextCursor": None}}
        statement = statement.where(ClassSession.teacher_user_id == principal.user_id)
    elif teacher is not None:
        statement = statement.where(ClassSession.teacher_user_id == teacher)
    if level is not None:
        statement = statement.where(ClassSession.level_id == level)
    if location is not None:
        statement = statement.where(ClassSession.location_id == location)
    if status_filter is not None:
        statement = statement.where(ClassSession.status == status_filter)
    elif not include_archived:
        statement = statement.where(ClassSession.status != "archived")
    match = prefix_match(q, ClassSession.title, ClassSession.title_en)
    if match is not None:
        statement = statement.where(match)
    if cursor:
        after_start, after_id = _decode_cursor(cursor, _parse_cursor_datetime, UUID)
        statement = statement.where(
            or_(
                ClassSession.starts_at > after_start,
                and_(ClassSession.starts_at == after_start, ClassSession.id > after_id),
            )
        )
    rows = list(
        (
            await session.scalars(
                statement.order_by(ClassSession.starts_at, ClassSession.id).limit(limit + 1)
            )
        ).all()
    )
    visible = rows[:limit]
    next_cursor = (
        _encode_cursor(_iso(visible[-1].starts_at), str(visible[-1].id))
        if len(rows) > limit
        else None
    )
    return {
        "items": await admin_class_responses(session, directory, visible),
        "page": {"nextCursor": next_cursor},
    }


@router.get("/admin/classes/{class_id}", operation_id="getAdminClass")
async def get_admin_class(
    class_id: UUID, principal: Teacher, session: Session, directory: Directory
) -> dict[str, Any]:
    """One class in any status, for the owner or its assigned professor (feature 004)."""
    item = await session.get(ClassSession, class_id)
    if item is None:
        raise HTTPException(404, "Class not found")
    await authorize(
        session,
        principal,
        own_action=Action.READ_ASSIGNED_CLASS,
        owner_action=Action.MANAGE_ALL_CLASSES,
        assigned_teacher_id=item.teacher_user_id,
    )
    return (await admin_class_responses(session, directory, [item]))[0]


async def admin_class_responses(
    session, directory: IdentityDirectory, items: list[ClassSession]
) -> list[dict[str, Any]]:
    """Planning's ``AdminClass``: the class shape plus ``teacherActive``.

    Unlike public readers, a deactivated teacher does not fail the response: the class is
    listed with ``teacherActive: false`` so the owner can reassign it.
    """
    teacher_ids = {item.teacher_user_id for item in items}
    try:
        names = await directory.get_active_teacher_names(await studio_id(session), teacher_ids)
    except IdentityDirectoryUnavailable as error:
        raise HTTPException(503, "Teacher information is temporarily unavailable") from error
    responses = await class_responses(
        session, items, {tid: names.get(tid, "") for tid in teacher_ids}
    )
    for response, item in zip(responses, items, strict=True):
        response["teacherActive"] = item.teacher_user_id in names
    return responses


class ConflictInterval(BaseModel):
    model_config = ConfigDict(extra="forbid")

    startsAt: AwareDatetime  # noqa: N815
    endsAt: AwareDatetime  # noqa: N815


class ConflictQuery(BaseModel):
    model_config = ConfigDict(extra="forbid")

    intervals: Annotated[list[ConflictInterval], Field(min_length=1, max_length=52)]
    teacherId: UUID  # noqa: N815
    locationId: UUID | None = None  # noqa: N815
    excludeClassIds: Annotated[list[UUID], Field(max_length=52)] = []  # noqa: N815


@router.post("/admin/classes/conflicts", operation_id="checkClassConflicts")
async def check_class_conflicts(
    body: ConflictQuery,
    request: Request,
    principal: Teacher,
    session: Session,
    directory: Directory,
) -> dict[str, Any]:
    """Warn about same-teacher or same-location overlaps; read-only, never blocks.

    A professor may check only their own schedule. When another teacher's class holds the
    location, the professor learns the times and the room, not the class or its teacher
    (research §5).
    """
    await authorize(
        session,
        principal,
        own_action=Action.MANAGE_ASSIGNED_CLASS,
        owner_action=Action.MANAGE_ALL_CLASSES,
        assigned_teacher_id=body.teacherId,
    )
    found = await find_conflicts(
        session,
        [(interval.startsAt, interval.endsAt) for interval in body.intervals],
        body.teacherId,
        body.locationId,
        body.excludeClassIds,
    )
    log_planning(
        "planning.conflicts.checked",
        request,
        principal,
        interval_count=len(body.intervals),
        conflict_count=sum(len(conflicts) for conflicts in found),
    )
    rendered = await render_conflicts(
        session,
        directory,
        principal,
        [[conflict_snapshot(conflict) for conflict in conflicts] for conflicts in found],
    )
    return {"items": [{"conflicts": conflicts} for conflicts in rendered]}


async def render_conflicts(
    session, directory: IdentityDirectory, principal, snapshots: list[list[dict[str, Any]]]
) -> list[list[dict[str, Any]]]:
    """Conflict snapshots as ``Conflict`` responses, disclosed per viewer (research §5).

    The owner sees every conflicting class. A professor sees their own classes in full; for
    another teacher's class they get the reason, times, and room, never its ID, title, or
    teacher.
    """
    owner = is_owner(principal)
    flat = [snapshot for group in snapshots for snapshot in group]

    def disclosed(snapshot: dict[str, Any]) -> bool:
        return owner or snapshot["teacherId"] == str(principal.user_id)

    teacher_ids = {UUID(s["teacherId"]) for s in flat if disclosed(s)}
    names: dict[UUID, str] = {}
    if teacher_ids:
        try:
            names = await directory.get_teacher_display_names(await studio_id(session), teacher_ids)
        except IdentityDirectoryUnavailable as error:
            raise HTTPException(503, "Teacher information is temporarily unavailable") from error
    places = await location_names(session, (UUID(s["locationId"]) for s in flat if s["locationId"]))

    def response(snapshot: dict[str, Any]) -> dict[str, Any]:
        shown = disclosed(snapshot)
        location_id = snapshot["locationId"]
        return {
            "reasons": snapshot["reasons"],
            "startsAt": _iso(datetime.fromisoformat(snapshot["startsAt"])),
            "endsAt": _iso(datetime.fromisoformat(snapshot["endsAt"])),
            "locationName": places.get(UUID(location_id)) if location_id else None,
            "classId": snapshot["classId"] if shown else None,
            "title": localized(snapshot["title"], snapshot["titleEn"]) if shown else None,
            "teacherName": names.get(UUID(snapshot["teacherId"])) if shown else None,
        }

    return [[response(snapshot) for snapshot in group] for group in snapshots]


async def _authorized_class(session, principal, class_id: UUID) -> ClassSession:
    item = await session.get(ClassSession, class_id)
    if item is None:
        raise HTTPException(404, "Class not found")
    await authorize(
        session,
        principal,
        own_action=Action.MANAGE_ASSIGNED_CLASS,
        owner_action=Action.MANAGE_ALL_CLASSES,
        assigned_teacher_id=item.teacher_user_id,
    )
    return item


async def _require_active_teacher(session, directory: IdentityDirectory, teacher_id: UUID) -> None:
    try:
        await directory.get_teacher_display_names(await studio_id(session), {teacher_id})
    except IdentityDirectoryUnavailable:
        raise PlanningProblem(
            422,
            "class.teacher_inactive",
            "teacherId",
            "The assigned teacher is not an active studio teacher",
        ) from None


def _require_allowed_teacher(principal, teacher_id: UUID) -> None:
    """Only the owner schedules or reassigns classes for someone else."""
    if not is_owner(principal) and teacher_id != principal.user_id:
        raise PlanningProblem(
            403,
            "class.teacher_not_allowed",
            "teacherId",
            "Only the owner can assign another teacher",
        )


async def _admin_response(session, directory, item: ClassSession) -> dict[str, Any]:
    await session.refresh(item)
    return (await admin_class_responses(session, directory, [item]))[0]


def proposal_response(proposal: ClassChangeProposal) -> dict[str, Any]:
    return {
        "id": str(proposal.id),
        "classId": str(proposal.class_session_id),
        "affectedBookingCount": proposal.affected_booking_count,
        "changes": proposal.changes,
        "status": proposal.status,
    }


def _version(if_match: str) -> int:
    try:
        return int(if_match.strip().removeprefix("W/").strip('"'))
    except ValueError:
        raise HTTPException(412, "If-Match must carry the class version") from None


@internal_router.post(
    "/internal/v1/studio/teachers/{teacher_id}/unresolved-classes",
    operation_id="listTeacherUnresolvedClasses",
    tags=["Internal services"],
    dependencies=[Depends(require_service("identity", operation="studio.teachers.read"))],
)
async def teacher_unresolved_classes(teacher_id: UUID, session: Session) -> dict[str, Any]:
    """Booked future classes still assigned to a teacher being offboarded (FR-019).

    Unbooked future classes do not block revocation; they are cancelled on completion.
    """
    booked, _unbooked = await teacher_future_classes(session, teacher_id)
    used = await capacity_counts(session, [item.id for item in booked], datetime.now(UTC))
    # Identity already knows the teacher; avoid a call back to it for the name.
    return {
        "items": [
            _class_response(item, "Offboarding teacher", used.get(item.id, 0)) for item in booked
        ]
    }


@internal_router.post(
    "/internal/v1/studio/teachers/{teacher_id}/cancel-unbooked-classes",
    operation_id="cancelTeacherUnbookedClasses",
    tags=["Internal services"],
    dependencies=[Depends(require_service("identity", operation="studio.teachers.offboard"))],
)
async def cancel_teacher_unbooked_classes(teacher_id: UUID, session: Session) -> dict[str, int]:
    """Cancel the offboarded teacher's unbooked future classes; 409 while booked ones remain.

    In the same transaction, every page and news post the teacher authored gets
    ``author_access_ended_at`` (feature 007, FR-031): they stay published, the owner keeps
    editing them, and the former author stays locked out even if the role is granted again.
    """
    try:
        cancelled = await cancel_unbooked_classes(session, teacher_id)
        ended = datetime.now(UTC)
        await session.execute(
            update(ContentPage)
            .where(
                ContentPage.created_by_user_id == teacher_id,
                ContentPage.author_access_ended_at.is_(None),
            )
            .values(author_access_ended_at=ended)
        )
        await session.execute(
            update(NewsPost)
            .where(
                NewsPost.author_user_id == teacher_id,
                NewsPost.author_access_ended_at.is_(None),
            )
            .values(author_access_ended_at=ended)
        )
        await session.commit()
    except BookingError as error:
        await session.rollback()
        raise HTTPException(error.status_code, error.detail) from None
    return {"cancelledCount": cancelled}
