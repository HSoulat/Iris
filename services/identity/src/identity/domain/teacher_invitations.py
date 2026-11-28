"""Owner-issued, single-use, seven-day professor invitations (digest-only storage)."""

from __future__ import annotations

import hashlib
import secrets
from datetime import UTC, datetime, timedelta
from uuid import UUID

from iris_security.attempts import ITEM_LOCK_THRESHOLD
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from identity.domain.security_audit import record_audit
from identity.domain.student_accounts import normalize_email
from identity.models.accounts import RoleAssignment, TeacherInvitation, User

INVITATION_TTL = timedelta(days=7)


class InvitationError(Exception):
    def __init__(
        self,
        detail: str,
        status_code: int = 409,
        *,
        invitation: TeacherInvitation | None = None,
    ) -> None:
        super().__init__(detail)
        self.detail = detail
        self.status_code = status_code
        # The existing invitation the rejected attempt used, so it counts toward its lock.
        self.invitation = invitation


def token_digest(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def invitation_status(invitation: TeacherInvitation, now: datetime) -> str:
    if invitation.revoked_at is not None:
        return "revoked"
    if invitation.accepted_at is not None:
        return "accepted"
    expires = invitation.expires_at
    expires = expires.replace(tzinfo=UTC) if expires.tzinfo is None else expires
    if expires <= now:
        return "expired"
    return "locked" if invitation.locked_at is not None else "pending"


async def _professor_slot_taken(session: AsyncSession, studio_id: UUID, now: datetime) -> bool:
    active = await session.scalar(
        select(RoleAssignment.id).where(
            RoleAssignment.studio_id == studio_id,
            RoleAssignment.role == "professor",
            RoleAssignment.status == "active",
        )
    )
    if active is not None:
        return True
    pending = await session.scalars(
        select(TeacherInvitation).where(
            TeacherInvitation.accepted_at.is_(None), TeacherInvitation.revoked_at.is_(None)
        )
    )
    return any(invitation_status(item, now) == "pending" for item in pending)


async def create_invitation(
    session: AsyncSession,
    *,
    email: str,
    owner_id: UUID,
    studio_id: UUID,
    request_id: str | None = None,
    now: datetime | None = None,
) -> tuple[TeacherInvitation, str]:
    """Return the invitation and its raw token (shown once; only the digest is stored)."""
    current_time = now or datetime.now(UTC)
    normalized = normalize_email(email)
    if await _professor_slot_taken(session, studio_id, current_time):
        raise InvitationError("The studio already has an active or invited professor")
    token = secrets.token_urlsafe(32)
    invitation = TeacherInvitation(
        email=normalized,
        token_digest=token_digest(token),
        invited_by_user_id=owner_id,
        expires_at=current_time + INVITATION_TTL,
        created_at=current_time,
    )
    session.add(invitation)
    await session.flush()
    await record_audit(
        session,
        "teacher_invitation.issued",
        actor_id=owner_id,
        request_id=request_id,
        metadata={"invitation_id": str(invitation.id)},
        now=current_time,
    )
    return invitation, token


async def count_rejection(
    session: AsyncSession,
    error: InvitationError,
    *,
    request_id: str | None = None,
    now: datetime | None = None,
) -> bool:
    """Count a rejected attempt against the matched invitation; True when it just locked."""
    invitation = error.invitation
    if invitation is None or invitation.locked_at is not None:
        return False
    current_time = now or datetime.now(UTC)
    invitation.failed_attempt_count += 1
    if invitation.failed_attempt_count < ITEM_LOCK_THRESHOLD:
        await session.flush()
        return False
    invitation.locked_at = current_time
    await session.flush()
    await record_audit(
        session,
        "teacher_invitation.locked",
        request_id=request_id,
        metadata={"invitation_id": str(invitation.id)},
        now=current_time,
    )
    return True


async def unlock_invitation(
    session: AsyncSession,
    invitation_id: UUID,
    *,
    owner_id: UUID,
    request_id: str | None = None,
    now: datetime | None = None,
) -> TeacherInvitation:
    """Owner re-enables a locked invitation; its expiry is unchanged (FR-022)."""
    invitation = await session.get(TeacherInvitation, invitation_id)
    if invitation is None:
        raise InvitationError("Invitation not found", 404)
    if invitation.locked_at is not None:
        invitation.locked_at = None
        invitation.failed_attempt_count = 0
        await session.flush()
        await record_audit(
            session,
            "teacher_invitation.unlocked",
            actor_id=owner_id,
            request_id=request_id,
            metadata={"invitation_id": str(invitation.id)},
            now=now or datetime.now(UTC),
        )
    return invitation


async def accept_invitation(
    session: AsyncSession,
    *,
    token: str,
    user_id: UUID,
    studio_id: UUID,
    request_id: str | None = None,
    now: datetime | None = None,
) -> TeacherInvitation:
    """Grant the professor role once, only to the invited email, before expiry."""
    current_time = now or datetime.now(UTC)
    invitation = await session.scalar(
        select(TeacherInvitation)
        .where(TeacherInvitation.token_digest == token_digest(token))
        .with_for_update()
    )
    user = await session.get(User, user_id)
    if invitation is not None and invitation.locked_at is not None:
        invitation = None  # A locked link looks exactly like an unknown one (FR-022).
    if invitation is None or user is None:
        await record_audit(
            session,
            "teacher_invitation.rejected",
            subject_id=user_id,
            request_id=request_id,
            metadata={"reason": "unknown"},
            now=current_time,
        )
        raise InvitationError("Invitation is not valid", 400)
    state = invitation_status(invitation, current_time)
    if state != "pending" or user.email != invitation.email:
        await record_audit(
            session,
            "teacher_invitation.rejected",
            subject_id=user_id,
            request_id=request_id,
            metadata={"reason": state if state != "pending" else "wrong_email"},
            now=current_time,
        )
        raise InvitationError(
            "Invitation is expired, used, or for another account", 410, invitation=invitation
        )
    active = await session.scalar(
        select(RoleAssignment.id).where(
            RoleAssignment.studio_id == studio_id,
            RoleAssignment.role == "professor",
            RoleAssignment.status == "active",
        )
    )
    if active is not None:
        raise InvitationError("The studio already has an active professor")
    invitation.accepted_at = current_time
    session.add(
        RoleAssignment(
            user_id=user_id,
            role="professor",
            studio_id=studio_id,
            status="active",
            granted_by=invitation.invited_by_user_id,
            granted_at=current_time,
        )
    )
    # Staff are customers too (T105): keep or add the student role next to professor.
    has_student = await session.scalar(
        select(RoleAssignment.id).where(
            RoleAssignment.user_id == user_id,
            RoleAssignment.studio_id == studio_id,
            RoleAssignment.role == "student",
            RoleAssignment.status == "active",
        )
    )
    if has_student is None:
        session.add(
            RoleAssignment(
                user_id=user_id,
                role="student",
                studio_id=studio_id,
                status="active",
                granted_by=invitation.invited_by_user_id,
                granted_at=current_time,
            )
        )
    await session.flush()
    await record_audit(
        session,
        "teacher_invitation.accepted",
        actor_id=user_id,
        subject_id=user_id,
        request_id=request_id,
        metadata={"invitation_id": str(invitation.id)},
        now=current_time,
    )
    return invitation
