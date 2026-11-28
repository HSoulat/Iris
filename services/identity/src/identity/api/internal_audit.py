"""Internal audit-write for commerce and studio (FR-034, FR-058, research §4 and §14).

Callers write the event *before* acting and fail closed when this call fails, so the
security log in identity stays the single audit record for finance and support actions.
"""

from __future__ import annotations

from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, status
from iris_security.http import require_service
from iris_security.workload import WorkloadIdentity
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.ext.asyncio import AsyncSession

from identity.api.problems import CodedProblem
from identity.db import get_session
from identity.domain.security_audit import record_audit

AUDIT_WRITE_OPERATION = "identity.audit.write"

ServiceAuditEventType = Literal[
    "finance.report.downloaded",
    "finance.adjustment_recorded",
    "support.partial_refund",
    "support.refund_retried",
    "support.restoration_retried",
    "support.booking_cancelled",
    "support.refund_override",
    "support.waitlist_moved",
    "support.waitlist_offered",
    # FR-022 attempt limits on voucher codes.
    "abuse.attempts_throttled",
    "abuse.voucher_locked",
    "support.voucher_unlocked",
    # Feature 005 FR-002: studio records each website appearance publish.
    "appearance.published",
    # Feature 002 FR-053: commerce records each change of the VAT setting.
    "settings.vat_changed",
    # Feature 007 (studio only): attendance overrides, location and media deletion,
    # content-language switch.
    "attendance.changed_after_window",
    "attendance.marks_cleared",
    "location.deleted",
    "studio.languages_changed",
    "media.deleted",
]

# Event types only the studio workload may write; commerce gets 403.
STUDIO_ONLY_EVENT_TYPES = frozenset(
    {
        "attendance.changed_after_window",
        "attendance.marks_cleared",
        "location.deleted",
        "studio.languages_changed",
        "media.deleted",
    }
)

internal_audit_router = APIRouter()


class ServiceAuditEvent(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    event_type: ServiceAuditEventType = Field(alias="eventType")
    actor_id: UUID = Field(alias="actorId")
    request_id: Annotated[str, Field(alias="requestId", min_length=1, max_length=128)]
    metadata: dict[str, str | int] = Field(default_factory=dict, max_length=20)


@internal_audit_router.post(
    "/internal/v1/security-audit-events",
    operation_id="recordServiceAuditEvent",
    tags=["Internal services"],
    status_code=status.HTTP_201_CREATED,
)
async def record_service_audit_event(
    body: ServiceAuditEvent,
    workload: Annotated[
        WorkloadIdentity,
        Depends(require_service("commerce", "studio", operation=AUDIT_WRITE_OPERATION)),
    ],
    session: Annotated[AsyncSession, Depends(get_session)],
) -> None:
    """Append one allowlisted event; metadata is redacted and records the calling service."""
    if body.event_type in STUDIO_ONLY_EVENT_TYPES and workload.service_name != "studio":
        raise CodedProblem(
            status.HTTP_403_FORBIDDEN, "forbidden", "This event type is not writable by the caller"
        )
    await record_audit(
        session,
        body.event_type,
        actor_id=body.actor_id,
        request_id=body.request_id,
        metadata={**body.metadata, "caller": workload.service_name},
    )
    await session.commit()
