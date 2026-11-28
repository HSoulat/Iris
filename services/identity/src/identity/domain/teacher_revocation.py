"""Professor offboarding: immediate sign-in disable, then completion once classes resolve."""

from __future__ import annotations

from datetime import UTC, datetime
from uuid import UUID, uuid4

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from identity.auth.web_sessions import revoke_session
from identity.domain.security_audit import record_audit
from identity.events.outbox import enqueue_event
from identity.models.accounts import (
    ApplicationSession,
    RoleAssignment,
    TeacherRevocation,
    User,
)


class RevocationError(Exception):
    def __init__(self, detail: str, status_code: int = 409) -> None:
        super().__init__(detail)
        self.detail = detail
        self.status_code = status_code


async def _professor_role(session: AsyncSession, teacher_id: UUID, studio_id: UUID):
    return await session.scalar(
        select(RoleAssignment).where(
            RoleAssignment.user_id == teacher_id,
            RoleAssignment.studio_id == studio_id,
            RoleAssignment.role == "professor",
            RoleAssignment.status == "active",
        )
    )


async def start_revocation(
    session: AsyncSession,
    *,
    teacher_id: UUID,
    owner_id: UUID,
    studio_id: UUID,
    request_id: str | None = None,
    now: datetime | None = None,
) -> TeacherRevocation:
    """Disable the account and revoke every session now; idempotent once started."""
    current_time = now or datetime.now(UTC)
    existing = await session.scalar(
        select(TeacherRevocation).where(TeacherRevocation.teacher_user_id == teacher_id)
    )
    if existing is not None and existing.completed_at is None:
        return existing
    if await _professor_role(session, teacher_id, studio_id) is None:
        raise RevocationError("No active professor with this ID", 404)
    user = await session.get(User, teacher_id)
    if user is None:
        raise RevocationError("No active professor with this ID", 404)
    user.status = "disabled"
    sessions = await session.scalars(
        select(ApplicationSession).where(ApplicationSession.user_id == teacher_id)
    )
    for app_session in sessions:
        revoke_session(app_session, current_time)
    revocation = existing or TeacherRevocation(teacher_user_id=teacher_id)
    revocation.started_by_user_id = owner_id
    revocation.started_at = current_time
    revocation.completed_at = None
    session.add(revocation)
    await session.flush()
    await enqueue_event(
        session,
        event_id=uuid4(),
        event_type="identity.teacher.access.revoked",
        aggregate_type="teacher_access",
        aggregate_id=teacher_id,
        aggregate_version=1,
        occurred_at=current_time,
        data={"teacherId": str(teacher_id)},
    )
    await record_audit(
        session,
        "teacher_revocation.started",
        actor_id=owner_id,
        subject_id=teacher_id,
        request_id=request_id,
        now=current_time,
    )
    return revocation


async def complete_revocation(
    session: AsyncSession,
    *,
    teacher_id: UUID,
    owner_id: UUID,
    studio_id: UUID,
    unresolved_class_count: int,
    request_id: str | None = None,
    now: datetime | None = None,
) -> TeacherRevocation:
    """Revoke the role once no future class remains assigned; history is retained."""
    current_time = now or datetime.now(UTC)
    revocation = await session.scalar(
        select(TeacherRevocation).where(TeacherRevocation.teacher_user_id == teacher_id)
    )
    if revocation is None:
        raise RevocationError("Revocation has not been started", 409)
    if revocation.completed_at is not None:
        return revocation
    if unresolved_class_count:
        raise RevocationError(
            f"{unresolved_class_count} future class(es) must be reassigned or cancelled first"
        )
    role = await _professor_role(session, teacher_id, studio_id)
    if role is not None:
        role.status = "revoked"
        role.revoked_at = current_time
    revocation.completed_at = current_time
    await session.flush()
    await record_audit(
        session,
        "teacher_revocation.completed",
        actor_id=owner_id,
        subject_id=teacher_id,
        request_id=request_id,
        now=current_time,
    )
    return revocation
