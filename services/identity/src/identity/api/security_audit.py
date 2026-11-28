"""Owner-only security audit history (redacted, 12-month retention)."""

from __future__ import annotations

import base64
import binascii
import json
from datetime import UTC, datetime
from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, HTTPException, Query
from iris_security.authorization import Action
from pydantic import AwareDatetime
from sqlalchemy import and_, or_, select

from identity.api.teacher_invitations import CurrentPrincipal, Session, require_owner_action
from identity.models.accounts import SecurityAuditEvent

router = APIRouter(tags=["Identity and security"])


@router.get("/security/audit-events", operation_id="listSecurityAuditEvents")
async def list_security_audit_events(
    principal: CurrentPrincipal,
    session: Session,
    event_type: Annotated[str | None, Query(alias="eventType", max_length=100)] = None,
    actor_id: Annotated[UUID | None, Query(alias="actorId")] = None,
    subject_id: Annotated[UUID | None, Query(alias="subjectId")] = None,
    from_: Annotated[AwareDatetime | None, Query(alias="from")] = None,
    to: AwareDatetime | None = None,
    cursor: Annotated[str | None, Query(max_length=512)] = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
) -> dict[str, Any]:
    """Newest first by ``(occurredAt, id)`` in cursor pages of 50 (FR-028).

    ``eventType`` is a prefix match (``support.`` lists every support action), ``actorId`` and
    ``subjectId`` match exactly, and ``from`` (inclusive) / ``to`` (exclusive) bound the time.
    """
    require_owner_action(principal, Action.READ_SECURITY_AUDIT)
    statement = select(SecurityAuditEvent)
    if event_type:
        statement = statement.where(
            SecurityAuditEvent.event_type.startswith(event_type, autoescape=True)
        )
    if actor_id is not None:
        statement = statement.where(SecurityAuditEvent.actor_user_id == actor_id)
    if subject_id is not None:
        statement = statement.where(SecurityAuditEvent.subject_user_id == subject_id)
    if from_ is not None:
        statement = statement.where(SecurityAuditEvent.occurred_at >= from_)
    if to is not None:
        statement = statement.where(SecurityAuditEvent.occurred_at < to)
    if cursor:
        occurred_at, event_id = _decode(cursor)
        statement = statement.where(
            or_(
                SecurityAuditEvent.occurred_at < occurred_at,
                and_(
                    SecurityAuditEvent.occurred_at == occurred_at,
                    SecurityAuditEvent.id < event_id,
                ),
            )
        )
    rows = list(
        (
            await session.scalars(
                statement.order_by(
                    SecurityAuditEvent.occurred_at.desc(), SecurityAuditEvent.id.desc()
                ).limit(limit + 1)
            )
        ).all()
    )
    visible = rows[:limit]
    next_cursor = _encode(visible[-1]) if len(rows) > limit else None
    return {
        "items": [
            {
                "id": str(event.id),
                "actorId": str(event.actor_user_id) if event.actor_user_id else None,
                "subjectId": str(event.subject_user_id) if event.subject_user_id else None,
                "eventType": event.event_type,
                "occurredAt": _iso(event.occurred_at),
                "requestId": event.request_id or "",
            }
            for event in visible
        ],
        "page": {"nextCursor": next_cursor},
    }


def _iso(value: datetime) -> str:
    aware = value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)
    return aware.isoformat().replace("+00:00", "Z")


def _encode(event: SecurityAuditEvent) -> str:
    raw = json.dumps([_iso(event.occurred_at), str(event.id)]).encode()
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def _decode(cursor: str) -> tuple[datetime, UUID]:
    try:
        raw = base64.urlsafe_b64decode(cursor + "=" * (-len(cursor) % 4))
        occurred, event_id = json.loads(raw)
        return datetime.fromisoformat(occurred.replace("Z", "+00:00")), UUID(event_id)
    except (binascii.Error, ValueError, TypeError):
        raise HTTPException(400, "Invalid pagination cursor") from None
