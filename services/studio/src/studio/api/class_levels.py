"""Class levels (FR-064, FR-065): the public list used by schedule filters and badges, and
the owner's editor (add, rename, reorder, retire; levels are never deleted).
"""

from datetime import UTC, datetime
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response, status
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from studio.api.errors import PlanningProblem
from studio.api.public_catalog import level_response
from studio.db import get_session
from studio.models import ClassLevel, ClassSession
from studio.security.teacher import Owner

router = APIRouter(tags=["Classes and bookings"])
Session = Annotated[AsyncSession, Depends(get_session)]


@router.get("/class-levels", operation_id="listClassLevels")
async def list_class_levels(session: Session) -> dict[str, list[dict[str, Any]]]:
    """Return active levels, plus retired ones still used by an upcoming scheduled class."""
    in_use = select(ClassSession.level_id).where(
        ClassSession.status == "scheduled",
        ClassSession.starts_at >= datetime.now(UTC),
    )
    levels = await session.scalars(
        select(ClassLevel)
        .where(or_(ClassLevel.status == "active", ClassLevel.id.in_(in_use)))
        .order_by(ClassLevel.position, ClassLevel.name_fr)
    )
    return {"items": [level_response(level) for level in levels]}


class LevelInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    nameFr: Annotated[str, Field(min_length=1, max_length=60)]  # noqa: N815
    nameEn: Annotated[str | None, Field(max_length=60)] = None  # noqa: N815


class LevelPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    nameFr: Annotated[str | None, Field(min_length=1, max_length=60)] = None  # noqa: N815
    nameEn: Annotated[str | None, Field(max_length=60)] = None  # noqa: N815
    status: Literal["active", "retired"] | None = None


class LevelOrder(BaseModel):
    model_config = ConfigDict(extra="forbid")

    levelIds: Annotated[list[UUID], Field(min_length=1)]  # noqa: N815


async def require_active_level(session: AsyncSession, level_id: UUID) -> ClassLevel:
    """A class may only be given an active level (FR-065); anything else is 422."""
    level = await session.get(ClassLevel, level_id)
    if level is None or level.status != "active":
        raise PlanningProblem(
            422, "class.level_inactive", "levelId", "Choose an active class level"
        )
    return level


async def _ensure_unique_active_name(
    session: AsyncSession, name: str, exclude: UUID | None = None
) -> None:
    statement = select(ClassLevel.id).where(
        ClassLevel.status == "active", func.lower(ClassLevel.name_fr) == name.lower()
    )
    if exclude is not None:
        statement = statement.where(ClassLevel.id != exclude)
    if await session.scalar(statement) is not None:
        raise PlanningProblem(
            422, "class_level.name_taken", "nameFr", "An active level already has this name"
        )


def _name_required() -> PlanningProblem:
    return PlanningProblem(
        422, "class_level.name_required", "nameFr", "The French name is required"
    )


def _clean(value: str | None) -> str | None:
    return value.strip() or None if value is not None else None


@router.get("/admin/class-levels", operation_id="listAdminClassLevels")
async def list_admin_class_levels(_: Owner, session: Session) -> dict[str, list[dict[str, Any]]]:
    """Every level, active and retired, in display order (owner)."""
    levels = await session.scalars(select(ClassLevel).order_by(ClassLevel.position, ClassLevel.id))
    return {"items": [level_response(level) for level in levels]}


@router.post(
    "/admin/class-levels", operation_id="createClassLevel", status_code=status.HTTP_201_CREATED
)
async def create_class_level(body: LevelInput, _: Owner, session: Session) -> dict[str, Any]:
    """Add an active level at the end of the list."""
    name = body.nameFr.strip()
    if not name:
        raise _name_required()
    await _ensure_unique_active_name(session, name)
    last = await session.scalar(select(func.max(ClassLevel.position)))
    level = ClassLevel(name_fr=name, name_en=_clean(body.nameEn), position=(last or 0) + 1)
    session.add(level)
    await session.commit()
    return level_response(level)


@router.patch("/admin/class-levels/{level_id}", operation_id="updateClassLevel")
async def update_class_level(
    level_id: UUID, body: LevelPatch, _: Owner, session: Session
) -> dict[str, Any]:
    """Rename (visible at once on every class using it) or retire/reactivate a level."""
    level = await session.get(ClassLevel, level_id)
    if level is None:
        raise HTTPException(status_code=404, detail="Level not found")
    fields = body.model_fields_set
    if not fields:
        raise PlanningProblem(422, "class_level.no_change", None, "Provide at least one change")
    name = _clean(body.nameFr) if "nameFr" in fields else level.name_fr
    if not name:
        raise _name_required()
    becomes_active = body.status == "active" or (body.status is None and level.status == "active")
    if becomes_active:
        await _ensure_unique_active_name(session, name, exclude=level.id)
    level.name_fr = name
    if "nameEn" in fields:
        level.name_en = _clean(body.nameEn)
    if body.status is not None:
        level.status = body.status
    await session.commit()
    await session.refresh(level)
    return level_response(level)


@router.put(
    "/admin/class-levels/order",
    operation_id="reorderClassLevels",
    status_code=status.HTTP_204_NO_CONTENT,
)
async def reorder_class_levels(body: LevelOrder, _: Owner, session: Session) -> Response:
    """Set the display order of every level at once; the list must name each level once."""
    levels = {level.id: level for level in await session.scalars(select(ClassLevel))}
    if len(body.levelIds) != len(set(body.levelIds)) or set(body.levelIds) != set(levels):
        raise PlanningProblem(
            422, "class_level.reorder_mismatch", "levelIds", "List every level exactly once"
        )
    for position, level_id in enumerate(body.levelIds, start=1):
        levels[level_id].position = position
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
