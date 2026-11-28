"""Owner-only professor offboarding routes."""

from __future__ import annotations

from typing import Any
from uuid import UUID

from fastapi import APIRouter, HTTPException, Request
from iris_security.authorization import Action

from identity.api.teacher_invitations import CurrentPrincipal, Session, require_owner_action
from identity.auth.principal import configured_studio_id
from identity.domain.teacher_revocation import (
    RevocationError,
    complete_revocation,
    start_revocation,
)

router = APIRouter(tags=["Identity and security"])
UNRESOLVED_OPERATION = "studio.teachers.read"
OFFBOARD_OPERATION = "studio.teachers.offboard"


async def unresolved_classes(request: Request, teacher_id: UUID) -> list[dict[str, Any]]:
    """Ask Studio for the teacher's future scheduled classes; fail closed if unavailable."""
    client = getattr(request.app.state, "studio_client", None)
    if client is None:
        raise HTTPException(503, "Studio is not reachable to check assigned classes")
    try:
        response = await client.post_json(
            f"/internal/v1/studio/teachers/{teacher_id}/unresolved-classes",
            {},
            operation=UNRESOLVED_OPERATION,
            expected_statuses={200},
        )
        return list(response.json()["items"])
    except Exception:  # Fail closed without leaking upstream detail.
        raise HTTPException(503, "Studio is not reachable to check assigned classes") from None


async def cancel_unbooked_classes(request: Request, teacher_id: UUID) -> None:
    """Have Studio cancel the teacher's unbooked future classes; fail closed (FR-019)."""
    client = getattr(request.app.state, "studio_client", None)
    if client is None:
        raise HTTPException(503, "Studio is not reachable to cancel unbooked classes")
    try:
        await client.post_json(
            f"/internal/v1/studio/teachers/{teacher_id}/cancel-unbooked-classes",
            {},
            operation=OFFBOARD_OPERATION,
            expected_statuses={200},
        )
    except Exception:  # A class booked meanwhile (409) or Studio down: retry later.
        raise HTTPException(
            503, "Unbooked classes could not be cancelled; check booked classes and retry"
        ) from None


@router.post("/teacher-revocations/{teacher_id}/start", operation_id="startTeacherRevocation")
async def start_teacher_revocation(
    teacher_id: UUID, principal: CurrentPrincipal, session: Session, request: Request
) -> dict[str, Any]:
    """Disable sign-in now and return future classes that still need resolution."""
    require_owner_action(principal, Action.MANAGE_TEACHER_INVITATIONS)
    try:
        await start_revocation(
            session,
            teacher_id=teacher_id,
            owner_id=principal.user_id,
            studio_id=configured_studio_id(),
            request_id=request.state.request_id,
        )
        await session.commit()
    except RevocationError as error:
        await session.rollback()
        raise HTTPException(error.status_code, error.detail) from None
    try:
        classes = await unresolved_classes(request, teacher_id)
    except HTTPException:
        classes = []  # Sign-in is already disabled; the owner can retry to list classes.
    return {"teacherId": str(teacher_id), "signInDisabled": True, "unresolvedClasses": classes}


@router.post("/teacher-revocations/{teacher_id}/complete", operation_id="completeTeacherRevocation")
async def complete_teacher_revocation(
    teacher_id: UUID, principal: CurrentPrincipal, session: Session, request: Request
) -> dict[str, str]:
    """Revoke the role once booked future classes are resolved; cancel the unbooked rest."""
    require_owner_action(principal, Action.MANAGE_TEACHER_INVITATIONS)
    classes = await unresolved_classes(request, teacher_id)
    if not classes:
        await cancel_unbooked_classes(request, teacher_id)
    try:
        await complete_revocation(
            session,
            teacher_id=teacher_id,
            owner_id=principal.user_id,
            studio_id=configured_studio_id(),
            unresolved_class_count=len(classes),
            request_id=request.state.request_id,
        )
        await session.commit()
    except RevocationError as error:
        await session.rollback()
        raise HTTPException(error.status_code, error.detail) from None
    return {"teacherId": str(teacher_id), "status": "revoked"}
