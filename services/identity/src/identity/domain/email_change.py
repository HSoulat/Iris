"""Email change flow (feature 011, US2): request, replace, cancel, confirm.

The new address takes effect only when its owner opens the emailed link. The token is 32
random bytes held only as a SHA-256 digest. Neither addresses nor tokens go to logs or audit
metadata. Callers commit; nothing here commits.
"""

from __future__ import annotations

import hashlib
import re
import secrets
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Protocol
from uuid import UUID

from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from identity.domain.security_audit import record_audit
from identity.domain.student_accounts import normalize_email
from identity.keycloak_admin import EmailUpdateResult
from identity.models.accounts import EmailChange, SecurityAuditEvent, User

VALIDITY = timedelta(hours=24)
CONFIRMED_EVENT = "email_change.confirmed"
_SHAPE = re.compile(r"[^\s@]+@[^\s@.]+(\.[^\s@.]+)+")


class EmailChangeError(Exception):
    """A stable-coded failure; ``status_code`` is the HTTP status the route reports."""

    def __init__(self, status_code: int, code: str, detail: str, field: str | None = None) -> None:
        super().__init__(code)
        self.status_code = status_code
        self.code = code
        self.detail = detail
        self.field = field


def address_unavailable() -> EmailChangeError:
    # One answer whoever holds the address (spec: no hint about other people's accounts).
    return EmailChangeError(
        409, "profile.email_unavailable", "This address cannot be used", "newEmail"
    )


def token_digest(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def _aware(value: datetime) -> datetime:
    return value if value.tzinfo else value.replace(tzinfo=UTC)


def _validated(raw: str, current: str) -> str:
    try:
        email = normalize_email(raw)
    except ValueError:
        email = ""
    if not _SHAPE.fullmatch(email):
        raise EmailChangeError(
            422, "profile.email_invalid", "A valid email is required", "newEmail"
        )
    if email == current:
        raise EmailChangeError(
            422, "profile.email_unchanged", "This is already your email", "newEmail"
        )
    return email


async def request_change(
    session: AsyncSession,
    user: User,
    new_email: str,
    *,
    request_id: str | None,
    now: datetime | None = None,
) -> tuple[str, str]:
    """Store a pending change replacing any earlier one; return (token, normalized address)."""
    current_time = now or datetime.now(UTC)
    email = _validated(new_email, user.email)
    # Expired rows would keep their unique address; drop them, and the caller's own row too.
    await session.execute(
        delete(EmailChange).where(
            (EmailChange.expires_at <= current_time) | (EmailChange.user_id == user.id)
        )
    )
    if await session.scalar(select(User.id).where(User.email == email)) is not None:
        raise address_unavailable()
    if await session.scalar(select(EmailChange.user_id).where(EmailChange.new_email == email)):
        raise address_unavailable()
    token = secrets.token_urlsafe(32)
    session.add(
        EmailChange(
            user_id=user.id,
            new_email=email,
            token_hash=token_digest(token),
            requested_at=current_time,
            expires_at=current_time + VALIDITY,
        )
    )
    await session.flush()
    await record_audit(
        session,
        "email_change.requested",
        actor_id=user.id,
        subject_id=user.id,
        request_id=request_id,
        now=current_time,
    )
    return token, email


async def cancel_change(
    session: AsyncSession, user_id: UUID, *, request_id: str | None, now: datetime | None = None
) -> None:
    """Drop the caller's pending change; nothing pending is fine."""
    result = await session.execute(delete(EmailChange).where(EmailChange.user_id == user_id))
    if result.rowcount:
        await record_audit(
            session,
            "email_change.cancelled",
            actor_id=user_id,
            subject_id=user_id,
            request_id=request_id,
            now=now,
        )


@dataclass(frozen=True)
class Confirmed:
    old_email: str
    language: str


class KeycloakEmailUpdater(Protocol):
    """The part of the Keycloak adapter the flow needs."""

    async def update_email(self, subject: str, email: str) -> EmailUpdateResult: ...


async def confirm_change(
    session: AsyncSession,
    token: str,
    keycloak: KeycloakEmailUpdater | None,
    *,
    request_id: str | None,
    now: datetime | None = None,
) -> Confirmed:
    """Apply the change in Keycloak, then locally. Raises ``EmailChangeError`` on refusal."""
    current_time = now or datetime.now(UTC)
    digest = token_digest(token)
    pending = await session.scalar(select(EmailChange).where(EmailChange.token_hash == digest))
    if pending is None or _aware(pending.expires_at) <= current_time:
        raise EmailChangeError(410, "profile.email_change_expired", "This link is no longer valid")
    user = await session.get(User, pending.user_id)
    if user is None or user.status != "active":
        raise EmailChangeError(410, "profile.email_change_expired", "This link is no longer valid")
    new_email = pending.new_email
    taken = await session.scalar(select(User.id).where(User.email == new_email, User.id != user.id))
    if taken is not None:
        raise address_unavailable()
    if keycloak is None:
        raise EmailChangeError(
            503, "profile.email_change_unavailable", "Changing the email is unavailable"
        )
    result = await keycloak.update_email(user.identity_subject, new_email)
    if result is EmailUpdateResult.ADDRESS_UNAVAILABLE:
        raise address_unavailable()
    if result is not EmailUpdateResult.UPDATED:
        raise EmailChangeError(
            503, "profile.email_change_unavailable", "Changing the email is unavailable"
        )
    # Single use: a concurrent confirmation that got here first leaves nothing to delete.
    deleted = await session.execute(
        delete(EmailChange).where(EmailChange.user_id == user.id, EmailChange.token_hash == digest)
    )
    if not deleted.rowcount:
        raise EmailChangeError(410, "profile.email_change_expired", "This link is no longer valid")
    old_email = user.email
    user.email = new_email
    await session.flush()
    await record_audit(
        session,
        CONFIRMED_EVENT,
        actor_id=user.id,
        subject_id=user.id,
        request_id=request_id,
        now=current_time,
    )
    return Confirmed(old_email=old_email, language=user.preferred_language)


async def confirmed_since(session: AsyncSession, user_id: UUID) -> datetime | None:
    """When the person's latest email change was confirmed, if ever."""
    value = await session.scalar(
        select(func.max(SecurityAuditEvent.occurred_at)).where(
            SecurityAuditEvent.event_type == CONFIRMED_EVENT,
            SecurityAuditEvent.subject_user_id == user_id,
        )
    )
    return _aware(value) if value is not None else None
