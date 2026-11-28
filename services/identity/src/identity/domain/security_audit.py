"""Append-only security audit events with secret redaction and 12-month retention."""

from __future__ import annotations

import re
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import delete
from sqlalchemy.ext.asyncio import AsyncSession

from identity.events.outbox import enqueue_event
from identity.models.accounts import SecurityAuditEvent

RETENTION = timedelta(days=365)
_SECRET_KEY = re.compile(
    r"(token|secret|password|code|credential|cookie|authorization|otp|seed|card)", re.I
)
_MAX_VALUE_LENGTH = 200


def redact(metadata: dict[str, Any] | None) -> dict[str, Any]:
    """Drop secret-looking keys and keep only short scalar values."""
    safe: dict[str, Any] = {}
    for key, value in (metadata or {}).items():
        if _SECRET_KEY.search(key):
            continue
        if isinstance(value, bool | int | float) or value is None:
            safe[key] = value
        elif isinstance(value, str):
            safe[key] = value[:_MAX_VALUE_LENGTH]
    return safe


async def record_audit(
    session: AsyncSession,
    event_type: str,
    *,
    actor_id: UUID | None = None,
    subject_id: UUID | None = None,
    request_id: str | None = None,
    metadata: dict[str, Any] | None = None,
    now: datetime | None = None,
) -> SecurityAuditEvent:
    """Append an audit row and an owner-only live hint in the caller's transaction."""
    current_time = now or datetime.now(UTC)
    event = SecurityAuditEvent(
        actor_user_id=actor_id,
        subject_user_id=subject_id,
        event_type=event_type,
        occurred_at=current_time,
        request_id=(request_id or "")[:128] or None,
        event_metadata=redact(metadata),
    )
    session.add(event)
    await session.flush()
    await enqueue_event(
        session,
        event_id=uuid4(),
        event_type="identity.security.audit.created",
        aggregate_type="security_audit",
        aggregate_id=event.id,
        aggregate_version=1,
        occurred_at=current_time,
    )
    return event


async def purge_expired(session: AsyncSession, now: datetime | None = None) -> int:
    """Delete audit events older than the 12-month retention horizon."""
    cutoff = (now or datetime.now(UTC)) - RETENTION
    result = await session.execute(
        delete(SecurityAuditEvent).where(SecurityAuditEvent.occurred_at < cutoff)
    )
    await session.commit()
    return int(result.rowcount or 0)
