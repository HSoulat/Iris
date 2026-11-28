"""Owner/professor authorization for studio administration (deny by default)."""

from __future__ import annotations

from typing import Annotated
from uuid import UUID

from fastapi import Depends, HTTPException
from iris_security.authorization import (
    Action,
    Principal,
    ResourceScope,
    Role,
    denial_code,
    is_authorized,
)
from iris_security.http import require_principal
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from studio.api.errors import PlanningProblem
from studio.models import Studio

_TEACHER_ROLES = frozenset({Role.OWNER, Role.PROFESSOR})


def require_teacher(principal: Annotated[Principal, Depends(require_principal)]) -> Principal:
    """Require an active owner or professor; per-resource checks happen in each route."""
    if not principal.roles & _TEACHER_ROLES:
        raise HTTPException(status_code=403, detail="Teacher access is required")
    return principal


def require_owner(principal: Annotated[Principal, Depends(require_principal)]) -> Principal:
    """Require the active studio owner."""
    if Role.OWNER not in principal.roles:
        raise HTTPException(status_code=403, detail="Owner access is required")
    return principal


Teacher = Annotated[Principal, Depends(require_teacher)]
Owner = Annotated[Principal, Depends(require_owner)]


async def studio_id(session: AsyncSession) -> UUID:
    """Return the authoritative single-studio ID for resource scopes."""
    value = await session.scalar(select(Studio.id))
    if value is None:
        raise HTTPException(status_code=503, detail="Studio is not configured")
    return value


async def authorize(
    session: AsyncSession,
    principal: Principal,
    *,
    own_action: Action,
    owner_action: Action,
    assigned_teacher_id: UUID | None = None,
    author_user_id: UUID | None = None,
) -> None:
    """Allow the owner studio-wide, or a professor for their assigned/authored resource."""
    scope = ResourceScope(
        studio_id=await studio_id(session),
        assigned_teacher_id=assigned_teacher_id,
        author_user_id=author_user_id,
    )
    if is_authorized(principal, owner_action, scope) or is_authorized(principal, own_action, scope):
        return
    code = denial_code(principal, owner_action, scope) or denial_code(principal, own_action, scope)
    raise PlanningProblem(403, code, None, "You are not allowed to manage this resource")


def is_owner(principal: Principal) -> bool:
    """Whether the principal holds the owner role (scope checks still apply)."""
    return Role.OWNER in principal.roles
