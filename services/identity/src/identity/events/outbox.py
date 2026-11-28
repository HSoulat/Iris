"""Identity-owned transactional event outbox."""

from datetime import datetime
from typing import Any
from uuid import UUID

from iris_events import AuthenticatedServiceClient, deliver_outbox_event
from iris_events.orm import (
    OutboxEventColumns,
    outbox_table_args,
    record_outbox_event,
)
from sqlalchemy.ext.asyncio import AsyncSession

from identity.models.base import Base


class OutboxEvent(Base, OutboxEventColumns):
    """An identity event committed atomically with its source state change."""

    __tablename__ = "identity_outbox_events"
    __table_args__ = outbox_table_args("identity")


async def enqueue_event(
    session: AsyncSession,
    *,
    event_id: UUID,
    event_type: str,
    aggregate_type: str,
    aggregate_id: UUID,
    aggregate_version: int,
    occurred_at: datetime,
    data: dict[str, Any] | None = None,
) -> OutboxEvent:
    """Add an event to the caller's transaction without committing it."""
    return await record_outbox_event(
        session,
        OutboxEvent,
        event_id=event_id,
        event_type=event_type,
        aggregate_type=aggregate_type,
        aggregate_id=aggregate_id,
        aggregate_version=aggregate_version,
        occurred_at=occurred_at,
        data=data,
    )


async def deliver_event(
    event: OutboxEvent,
    client: AuthenticatedServiceClient,
    *,
    request_id: str | None = None,
) -> int:
    """Deliver to notifications with an operation-scoped workload token."""
    return await deliver_outbox_event(event, client, request_id=request_id)
