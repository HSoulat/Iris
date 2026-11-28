"""Owner administration entry points: professor MFA reset and the owner route group."""

from __future__ import annotations

from typing import Any
from uuid import UUID

from fastapi import APIRouter, HTTPException, Request, Response, status
from iris_security.authorization import Action
from sqlalchemy import select

from identity.api.security_audit import router as audit_router
from identity.api.teacher_invitations import (
    CurrentPrincipal,
    Session,
    require_owner_action,
)
from identity.api.teacher_invitations import router as invitations_router
from identity.api.teacher_revocation import router as revocation_router
from identity.auth.principal import configured_studio_id
from identity.domain.security_audit import record_audit
from identity.models.accounts import RoleAssignment, TeacherRevocation, User

router = APIRouter(tags=["Identity and security"])
router.include_router(invitations_router)
router.include_router(revocation_router)
router.include_router(audit_router)


@router.get("/security/teachers", operation_id="listTeacherAccounts")
async def list_teacher_accounts(principal: CurrentPrincipal, session: Session) -> dict[str, Any]:
    """Owner-only list of the studio's teacher accounts for MFA reset and offboarding.

    ``status`` is ``active``, ``revoking`` (sign-in disabled, future classes unresolved), or
    ``revoked``; revoked professors stay listed because their history is retained.
    """
    require_owner_action(principal, Action.MANAGE_TEACHER_INVITATIONS)
    rows = (
        await session.execute(
            select(User, RoleAssignment, TeacherRevocation)
            .join(RoleAssignment, RoleAssignment.user_id == User.id)
            .outerjoin(TeacherRevocation, TeacherRevocation.teacher_user_id == User.id)
            .where(
                RoleAssignment.studio_id == configured_studio_id(),
                RoleAssignment.role.in_(("owner", "professor")),
            )
            .order_by(RoleAssignment.role.desc(), User.display_name, User.id)
        )
    ).all()
    items = []
    for user, role, revocation in rows:
        if role.status == "revoked":
            state = "revoked"
        elif revocation is not None and revocation.completed_at is None:
            state = "revoking"
        else:
            state = "active"
        items.append(
            {
                "id": str(user.id),
                "displayName": user.display_name,
                "email": user.email,
                "role": role.role,
                "status": state,
            }
        )
    return {"items": items}


@router.post(
    "/teachers/{teacher_id}/mfa-resets",
    operation_id="resetTeacherMfa",
    status_code=status.HTTP_202_ACCEPTED,
)
async def reset_teacher_mfa(
    teacher_id: UUID, principal: CurrentPrincipal, session: Session, request: Request
) -> Response:
    """Audit the owner-verified request and hand it to the identity provider adapter.

    The provider-specific reset is blocked until the identity provider decision (T023/T058).
    """
    require_owner_action(principal, Action.MANAGE_TEACHER_INVITATIONS)
    role = await session.scalar(
        select(RoleAssignment.id).where(
            RoleAssignment.user_id == teacher_id,
            RoleAssignment.studio_id == configured_studio_id(),
            RoleAssignment.role == "professor",
            RoleAssignment.status == "active",
        )
    )
    if role is None:
        raise HTTPException(409, "No active professor with this ID")
    adapter = getattr(request.app.state, "mfa_provider", None)
    await record_audit(
        session,
        "teacher_mfa_reset.requested",
        actor_id=principal.user_id,
        subject_id=teacher_id,
        request_id=request.state.request_id,
        metadata={"provider_configured": adapter is not None},
    )
    await session.commit()
    if adapter is None:
        raise HTTPException(503, "MFA reset requires the identity provider integration")
    await adapter.reset_mfa(teacher_id)
    return Response(status_code=status.HTTP_202_ACCEPTED)
