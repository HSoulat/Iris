"""Idempotent insertion helpers for SQLAlchemy inbox tables."""

from datetime import datetime
from typing import Any
from uuid import UUID

from sqlalchemy.dialects.postgresql import insert as postgresql_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.ext.asyncio import AsyncSession

from iris_events.orm import InboxEventColumns, validate_event_data


async def accept_inbox_event(
    session: AsyncSession,
    model: type[InboxEventColumns],
    event: dict[str, Any],
) -> bool:
    """Insert an event once; return False when its event ID was already accepted."""
    event_type = event["eventType"]
    aggregate_type = event["aggregateType"]
    aggregate_version = event["aggregateVersion"]
    if (
        not isinstance(event_type, str)
        or not event_type.strip()
        or len(event_type) > 120
        or not isinstance(aggregate_type, str)
        or not aggregate_type.strip()
        or len(aggregate_type) > 80
    ):
        raise ValueError("Event type and aggregate type must be valid bounded identifiers")
    if not isinstance(aggregate_version, int) or isinstance(aggregate_version, bool):
        raise ValueError("aggregateVersion must be an integer")
    if aggregate_version < 1:
        raise ValueError("aggregateVersion must be positive")
    values = {
        "event_id": UUID(str(event["eventId"])),
        "event_type": event_type,
        "aggregate_type": aggregate_type,
        "aggregate_id": UUID(str(event["aggregateId"])),
        "aggregate_version": aggregate_version,
        "occurred_at": _parse_datetime(event["occurredAt"]),
        "data": event.get("data", {}),
    }
    validate_event_data(values["event_type"], values["data"])
    dialect = session.get_bind().dialect.name
    if dialect == "postgresql":
        statement = postgresql_insert(model).values(**values)
    elif dialect == "sqlite":
        statement = sqlite_insert(model).values(**values)
    else:
        raise RuntimeError(f"Unsupported inbox database dialect: {dialect}")
    result = await session.execute(statement.on_conflict_do_nothing(index_elements=["event_id"]))
    return result.rowcount == 1


def _parse_datetime(value: Any) -> datetime:
    if isinstance(value, datetime):
        result = value
    elif isinstance(value, str):
        result = datetime.fromisoformat(value.replace("Z", "+00:00"))
    else:
        raise ValueError("occurredAt must be a date-time")
    if result.tzinfo is None or result.utcoffset() is None:
        raise ValueError("occurredAt must include a timezone")
    return result
