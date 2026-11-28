"""Owner-only invitation issue and authenticated, email-bound acceptance."""

from __future__ import annotations

import base64
import binascii
import json
import logging
import os
from datetime import UTC, datetime
from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request, status
from iris_security.attempts import THROTTLED_DETAIL, caller_of, record_failure, throttled
from iris_security.authorization import Action, Principal, ResourceScope, denial_code, is_authorized
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import and_, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from identity.api.problems import CodedProblem
from identity.auth.principal import configured_studio_id, require_principal
from identity.db import get_session
from identity.domain.security_audit import record_audit
from identity.domain.teacher_invitations import (
    InvitationError,
    accept_invitation,
    count_rejection,
    create_invitation,
    invitation_status,
    unlock_invitation,
)
from identity.models.accounts import FailedAttempt, TeacherInvitation

router = APIRouter(tags=["Identity and security"])
logger = logging.getLogger(__name__)
INVITATION_SCOPE = "invitation"
Session = Annotated[AsyncSession, Depends(get_session)]
CurrentPrincipal = Annotated[Principal, Depends(require_principal)]


class InvitationInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    email: Annotated[str, Field(min_length=3, max_length=320)]


class AcceptanceInput(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    invitation_token: Annotated[str, Field(alias="invitationToken", min_length=16, max_length=256)]


def require_owner_action(principal: Principal, action: Action) -> None:
    """Owner role, active account, recent MFA, and same studio, via the shared policy."""
    scope = ResourceScope(studio_id=configured_studio_id())
    if not is_authorized(principal, action, scope):
        detail = "Owner access with recent MFA is required"
        code = denial_code(principal, action, scope)
        if code is not None:
            raise CodedProblem(403, code, detail)
        raise HTTPException(status_code=403, detail=detail)


@router.post(
    "/teacher-invitations", operation_id="inviteTeacher", status_code=status.HTTP_201_CREATED
)
async def invite_teacher(
    body: InvitationInput,
    principal: CurrentPrincipal,
    session: Session,
    request: Request,
    idempotency_key: Annotated[str, Header(alias="Idempotency-Key", min_length=16, max_length=128)],
) -> dict[str, Any]:
    """Issue a seven-day single-use invitation; the accept link is returned only once."""
    del idempotency_key  # Duplicate issues are rejected by the one-professor rule.
    require_owner_action(principal, Action.MANAGE_TEACHER_INVITATIONS)
    try:
        invitation, token = await create_invitation(
            session,
            email=str(body.email),
            owner_id=principal.user_id,
            studio_id=configured_studio_id(),
            request_id=request.state.request_id,
        )
        await session.commit()
    except InvitationError as error:
        await session.rollback()
        raise HTTPException(error.status_code, error.detail) from None
    except ValueError:
        await session.rollback()
        raise HTTPException(422, "A valid email address is required") from None
    base = os.environ.get("IRIS_WEB_BASE_URL", "").rstrip("/")
    accept_url = f"{base}/invitations/accept#token={token}" if base else None
    response = invitation_response(invitation)
    return {
        **response,
        "acceptUrl": accept_url,
        "invitationToken": None if base else token,
        "emailDelivery": await _email_invitation(
            request, invitation.email, accept_url, response["expiresAt"]
        ),
    }


async def _email_invitation(
    request: Request, email: str, accept_url: str | None, expires_at: str
) -> str:
    """Ask Notifications to email the link now (FR-009); the owner can always share it.

    Returns ``sent``, ``not_configured``, ``failed``, or ``unavailable`` (Notifications
    unreachable or no web link to send). The token is never logged or persisted here.
    """
    client = getattr(request.app.state, "notifications_client", None)
    if client is None or accept_url is None:
        return "unavailable"
    try:
        result = await client.post_json(
            "/internal/v1/invitation-emails",
            {"email": email, "acceptUrl": accept_url, "expiresAt": expires_at},
            operation="notifications.invitation_email.send",
            expected_statuses={200},
            request_id=request.state.request_id,
        )
        payload = result.json()
        status_value = payload.get("status") if isinstance(payload, dict) else None
    except Exception:  # Delivery is best effort; the invitation itself is already issued.
        logger.warning("invitation_email_unavailable")
        return "unavailable"
    return status_value if status_value in ("sent", "not_configured", "failed") else "unavailable"


@router.post("/teacher-invitations/accept", operation_id="acceptTeacherInvitation")
async def accept_teacher_invitation(
    body: AcceptanceInput, principal: CurrentPrincipal, session: Session, request: Request
) -> dict[str, Any]:
    """Accept as the signed-in invitee; MFA is enforced before any privileged action.

    FR-022: 10 failures per account or 30 per address in 15 minutes are refused with 429
    before any lookup; 20 rejected attempts with one link lock it until the owner unlocks it.
    """
    caller = caller_of(request, principal.user_id)
    if await throttled(session, FailedAttempt, INVITATION_SCOPE, caller):
        raise HTTPException(429, THROTTLED_DETAIL)
    try:
        invitation = await accept_invitation(
            session,
            token=body.invitation_token,
            user_id=principal.user_id,
            studio_id=configured_studio_id(),
            request_id=request.state.request_id,
        )
        await session.commit()
    except InvitationError as error:
        newly = await record_failure(session, FailedAttempt, INVITATION_SCOPE, caller)
        if newly:
            await record_audit(
                session,
                "teacher_invitation.attempts_throttled",
                actor_id=principal.user_id,
                request_id=request.state.request_id,
                metadata={"subject": newly},
            )
        await count_rejection(session, error, request_id=request.state.request_id)
        await session.commit()  # Keep the audited rejection and the counters.
        raise HTTPException(error.status_code, error.detail) from None
    return invitation_response(invitation)


@router.get("/teacher-invitations", operation_id="listTeacherInvitations")
async def list_teacher_invitations(
    principal: CurrentPrincipal,
    session: Session,
    q: Annotated[str | None, Query(max_length=100)] = None,
    cursor: Annotated[str | None, Query(max_length=512)] = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
) -> dict[str, Any]:
    """Owner-only invitation history, newest first, in cursor pages of 50 (FR-028).

    ``q`` is a case-insensitive prefix match on the invited address; tokens are never returned.
    """
    require_owner_action(principal, Action.MANAGE_TEACHER_INVITATIONS)
    statement = select(TeacherInvitation)
    needle = (q or "").strip().lower()
    if needle:
        statement = statement.where(
            func.lower(TeacherInvitation.email).startswith(needle, autoescape=True)
        )
    if cursor:
        created_at, invitation_id = _decode_cursor(cursor)
        statement = statement.where(
            or_(
                TeacherInvitation.created_at < created_at,
                and_(
                    TeacherInvitation.created_at == created_at,
                    TeacherInvitation.id < invitation_id,
                ),
            )
        )
    rows = list(
        (
            await session.scalars(
                statement.order_by(
                    TeacherInvitation.created_at.desc(), TeacherInvitation.id.desc()
                ).limit(limit + 1)
            )
        ).all()
    )
    visible = rows[:limit]
    next_cursor = _encode_cursor(visible[-1]) if len(rows) > limit else None
    return {
        "items": [invitation_response(item) for item in visible],
        "page": {"nextCursor": next_cursor},
    }


def _encode_cursor(invitation: TeacherInvitation) -> str:
    created = invitation.created_at
    created = created.replace(tzinfo=UTC) if created.tzinfo is None else created.astimezone(UTC)
    raw = json.dumps([created.isoformat(), str(invitation.id)]).encode()
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def _decode_cursor(cursor: str) -> tuple[datetime, UUID]:
    try:
        raw = base64.urlsafe_b64decode(cursor + "=" * (-len(cursor) % 4))
        created, invitation_id = json.loads(raw)
        parsed = datetime.fromisoformat(created)
        if parsed.tzinfo is None:
            raise ValueError("cursor timestamp needs a time zone")
        return parsed, UUID(invitation_id)
    except (binascii.Error, ValueError, TypeError):
        raise HTTPException(400, "Invalid pagination cursor") from None


@router.post("/teacher-invitations/{invitation_id}/unlock", operation_id="unlockTeacherInvitation")
async def unlock_teacher_invitation(
    invitation_id: UUID, principal: CurrentPrincipal, session: Session, request: Request
) -> dict[str, Any]:
    """Owner re-enables an invitation locked after repeated rejected attempts (FR-022)."""
    require_owner_action(principal, Action.MANAGE_TEACHER_INVITATIONS)
    try:
        invitation = await unlock_invitation(
            session,
            invitation_id,
            owner_id=principal.user_id,
            request_id=request.state.request_id,
        )
        await session.commit()
    except InvitationError as error:
        await session.rollback()
        raise HTTPException(error.status_code, error.detail) from None
    return invitation_response(invitation)


def invitation_response(invitation: TeacherInvitation) -> dict[str, Any]:
    expires = invitation.expires_at
    expires = expires.replace(tzinfo=UTC) if expires.tzinfo is None else expires
    return {
        "id": str(invitation.id),
        "email": invitation.email,
        "expiresAt": expires.isoformat().replace("+00:00", "Z"),
        "status": invitation_status(invitation, datetime.now(UTC)),
    }
