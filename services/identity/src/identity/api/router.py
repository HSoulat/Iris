"""Versioned REST routes for the identity service."""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Query
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from identity.api.agreement import router as agreement_router
from identity.api.attention import router as attention_router
from identity.api.me import router as me_router
from identity.api.profile import router as profile_router
from identity.api.web_sign_in import router as web_sign_in_router
from identity.db import get_session
from identity.models import RoleAssignment, TeacherRevocation, User

router = APIRouter()
router.include_router(agreement_router)
router.include_router(attention_router)
router.include_router(me_router)
router.include_router(profile_router)
router.include_router(web_sign_in_router)


@router.get("/public/teachers", operation_id="listPublicTeachers")
async def list_public_teachers(
    studio_id: Annotated[UUID, Query(alias="studioId")],
    ids: Annotated[list[UUID], Query(min_length=1, max_length=100)],
    session: Annotated[AsyncSession, Depends(get_session)],
) -> dict[str, list[dict[str, str]]]:
    """Return public names (legal name if none) of active teachers assigned to this studio."""
    teachers = (
        await session.execute(
            select(User.id, User.display_name, User.public_display_name)
            .join(RoleAssignment, RoleAssignment.user_id == User.id)
            .outerjoin(
                TeacherRevocation,
                (TeacherRevocation.teacher_user_id == User.id)
                & TeacherRevocation.completed_at.is_(None),
            )
            .where(
                User.id.in_(ids),
                # A professor being offboarded keeps a public name until classes are resolved.
                or_(User.status == "active", TeacherRevocation.id.is_not(None)),
                RoleAssignment.studio_id == studio_id,
                RoleAssignment.role.in_(("owner", "professor")),
                RoleAssignment.status == "active",
            )
            .distinct()
            .order_by(User.id)
        )
    ).all()
    items = []
    for user_id, display_name, public_name in teachers:
        shown = (public_name or "").strip() or display_name.strip()
        if shown:
            items.append({"id": str(user_id), "displayName": shown})
    return {"items": items}
