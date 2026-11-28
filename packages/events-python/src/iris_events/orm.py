"""Reusable SQLAlchemy columns and operations for durable Iris events."""

import re
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import httpx
from sqlalchemy import JSON, CheckConstraint, DateTime, Index, Integer, String, Uuid, func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Mapped, mapped_column

MAX_RETRY_DELAY = timedelta(minutes=15)
_ERROR_CODE = re.compile(r"[a-z][a-z0-9_]{0,63}\Z")
# Routing fields are opaque user/resource IDs used by notifications to pick recipients;
# they are stripped before any live frame reaches a client.
ROUTING_FIELDS = frozenset({"studentId", "classId", "teacherId", "passId", "paymentId"})
_BOOKING_FIELDS = frozenset({"studentId", "classId", "teacherId"})
_WAITLIST_FIELDS = frozenset({"waitlistEntryId", "changeCategory", "studentId", "classId"})
_EVENT_DATA_FIELDS = {
    # Set only for classes created by a weekly series: an opaque refetch hint (feature 004).
    "studio.class.created": frozenset({"seriesId"}),
    "studio.class.updated": frozenset({"changeCategories"}),
    "studio.booking.pending": _BOOKING_FIELDS,
    "studio.booking.confirmed": _BOOKING_FIELDS,
    "studio.booking.cancelled": _BOOKING_FIELDS,
    "studio.booking.expired": _BOOKING_FIELDS,
    # Private notice to one booked student that their class's time/place/capacity changed.
    "studio.booking.class_changed": _BOOKING_FIELDS | {"changeCategories"},
    "studio.waitlist.joined": _WAITLIST_FIELDS,
    "studio.waitlist.offer.created": _WAITLIST_FIELDS,
    "studio.waitlist.offer.expired": _WAITLIST_FIELDS,
    "studio.waitlist.withdrawn": _WAITLIST_FIELDS,
    "identity.teacher.access.revoked": frozenset({"teacherId"}),
    "studio.attendance.updated": frozenset({"classId", "teacherId"}),
    "studio.class.cancelled": frozenset({"classId", "teacherId"}),
    "commerce.payment.confirmed": frozenset({"studentId", "paymentId"}),
    "commerce.payment.failed": frozenset({"studentId", "paymentId"}),
    # Amount, currency, and reason let notifications tell the student what was refunded (FR-066).
    "commerce.refund.status.changed": frozenset(
        {"studentId", "paymentId", "amountMinor", "currency", "reason"}
    ),
    "commerce.pass.balance.updated": frozenset({"studentId", "passId"}),
}
_UUID_FIELDS = ("waitlistEntryId", "seriesId", *sorted(ROUTING_FIELDS))
_CHANGE_CATEGORIES = frozenset({"capacity", "location", "status", "teacher", "time"})
_CATEGORY_VALUE = re.compile(r"[a-z][a-z0-9_]{0,39}\Z")
_CURRENCY = re.compile(r"[A-Z]{3}\Z")


class OutboxEventColumns:
    """Columns shared by service-owned transactional outbox tables."""

    id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid4)
    event_id: Mapped[UUID] = mapped_column(
        Uuid(as_uuid=True), nullable=False, unique=True, default=uuid4
    )
    event_type: Mapped[str] = mapped_column(String(120), nullable=False)
    aggregate_type: Mapped[str] = mapped_column(String(80), nullable=False)
    aggregate_id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), nullable=False)
    aggregate_version: Mapped[int] = mapped_column(Integer, nullable=False)
    occurred_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    data: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    attempts: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    next_attempt_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    delivered_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    dead_lettered_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    last_error_code: Mapped[str | None] = mapped_column(String(64), nullable=True)


class InboxEventColumns:
    """Columns shared by durable, event-ID-deduplicated inbox tables."""

    event_id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True)
    event_type: Mapped[str] = mapped_column(String(120), nullable=False)
    aggregate_type: Mapped[str] = mapped_column(String(80), nullable=False)
    aggregate_id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), nullable=False)
    aggregate_version: Mapped[int] = mapped_column(Integer, nullable=False)
    occurred_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    data: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False)
    received_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    processed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


def outbox_table_args(service: str) -> tuple[object, ...]:
    """Return per-service outbox constraints and its due-delivery index."""
    return (
        CheckConstraint("aggregate_version > 0", name=f"ck_{service}_outbox_aggregate_version"),
        CheckConstraint("attempts >= 0", name=f"ck_{service}_outbox_attempts"),
        Index(f"ix_{service}_outbox_next_attempt_at", "next_attempt_at"),
    )


def inbox_table_args(service: str) -> tuple[object, ...]:
    """Return per-service inbox constraints and its pending-processing index."""
    return (
        CheckConstraint("aggregate_version > 0", name=f"ck_{service}_inbox_aggregate_version"),
        Index(f"ix_{service}_inbox_processed_at", "processed_at"),
    )


def validate_event_data(event_type: str, data: dict[str, Any]) -> None:
    """Enforce the event contract's minimal, non-sensitive data allowlist."""
    if not isinstance(event_type, str) or not event_type.strip() or len(event_type) > 120:
        raise ValueError("event_type must be a non-empty string of at most 120 characters")
    if not isinstance(data, dict):
        raise ValueError("event data must be an object")
    allowed_fields = _EVENT_DATA_FIELDS.get(event_type, frozenset())
    if set(data) - allowed_fields:
        raise ValueError("Event data contains fields not allowed for this event type")
    categories = data.get("changeCategories")
    if categories is not None and (
        not isinstance(categories, list)
        or not categories
        or any(
            not isinstance(category, str) or category not in _CHANGE_CATEGORIES
            for category in categories
        )
    ):
        raise ValueError("changeCategories contains an unsupported category")
    for name in _UUID_FIELDS:
        value = data.get(name)
        if value is None:
            continue
        if not isinstance(value, str):
            raise ValueError(f"{name} must be a UUID string")
        try:
            UUID(value)
        except (ValueError, TypeError, AttributeError) as error:
            raise ValueError(f"{name} must be a UUID") from error
    amount = data.get("amountMinor")
    if amount is not None and (
        not isinstance(amount, int) or isinstance(amount, bool) or amount < 1
    ):
        raise ValueError("amountMinor must be a positive integer")
    currency = data.get("currency")
    if currency is not None and (
        not isinstance(currency, str) or not _CURRENCY.fullmatch(currency)
    ):
        raise ValueError("currency must be a three-letter code")
    reason = data.get("reason")
    if reason is not None and (
        not isinstance(reason, str) or not _CATEGORY_VALUE.fullmatch(reason)
    ):
        raise ValueError("reason must be a safe reason code")
    change_category = data.get("changeCategory")
    if change_category is not None and (
        not isinstance(change_category, str) or not _CATEGORY_VALUE.fullmatch(change_category)
    ):
        raise ValueError("changeCategory must be a safe category identifier")


def event_envelope(event: OutboxEventColumns) -> dict[str, Any]:
    """Serialize an outbox row using the shared internal REST event contract."""
    occurred_at = _utc(event.occurred_at)
    return {
        "eventId": str(event.event_id),
        "eventType": event.event_type,
        "aggregateType": event.aggregate_type,
        "aggregateId": str(event.aggregate_id),
        "aggregateVersion": event.aggregate_version,
        "occurredAt": occurred_at.astimezone(UTC).isoformat().replace("+00:00", "Z"),
        "data": event.data,
    }


async def record_outbox_event(
    session: AsyncSession,
    model: type[OutboxEventColumns],
    *,
    event_id: UUID,
    event_type: str,
    aggregate_type: str,
    aggregate_id: UUID,
    aggregate_version: int,
    occurred_at: datetime,
    data: dict[str, Any] | None = None,
) -> OutboxEventColumns:
    """Add an outbox row without committing, so callers share the domain transaction."""
    if isinstance(aggregate_version, bool):
        raise ValueError("aggregate_version must be an integer")
    if aggregate_version < 1:
        raise ValueError("aggregate_version must be positive")
    if occurred_at.tzinfo is None or occurred_at.utcoffset() is None:
        raise ValueError("occurred_at must be timezone-aware")
    if (
        not isinstance(aggregate_type, str)
        or not aggregate_type.strip()
        or len(aggregate_type) > 80
    ):
        raise ValueError("aggregate_type must be a non-empty string of at most 80 characters")
    event_data = {} if data is None else data
    validate_event_data(event_type, event_data)
    event = model(
        event_id=event_id,
        event_type=event_type,
        aggregate_type=aggregate_type,
        aggregate_id=aggregate_id,
        aggregate_version=aggregate_version,
        occurred_at=occurred_at.astimezone(UTC),
        data=event_data,
        next_attempt_at=datetime.now(UTC),
    )
    session.add(event)
    await session.flush()
    return event


def record_delivery_failure(
    event: OutboxEventColumns,
    *,
    error_code: str,
    now: datetime | None = None,
    max_attempts: int = 12,
) -> None:
    """Schedule bounded exponential retry or mark the event for operator replay."""
    if not _ERROR_CODE.fullmatch(error_code):
        raise ValueError("error_code must be a safe lowercase identifier")
    if max_attempts < 1:
        raise ValueError("max_attempts must be positive")
    current_time = _utc(now or datetime.now(UTC))
    event.attempts += 1
    event.last_error_code = error_code
    if event.attempts >= max_attempts:
        event.next_attempt_at = None
        event.dead_lettered_at = current_time
        return
    delay = min(timedelta(seconds=2 ** min(event.attempts, 10)), MAX_RETRY_DELAY)
    event.next_attempt_at = current_time + delay


def replay_dead_letter(event: OutboxEventColumns, *, now: datetime | None = None) -> None:
    """Reset a dead-lettered event for an explicit operator-authorized replay."""
    if event.delivered_at is not None:
        raise ValueError("Delivered events cannot be replayed")
    if event.dead_lettered_at is None:
        raise ValueError("Only dead-lettered events can be replayed")
    event.attempts = 0
    event.next_attempt_at = _utc(now or datetime.now(UTC))
    event.dead_lettered_at = None
    event.last_error_code = None


async def deliver_outbox_event(
    event: OutboxEventColumns,
    client: Any,
    *,
    request_id: str | None = None,
) -> int:
    """Deliver an event and mark it accepted for persistence by the caller's transaction."""
    response = await client.post_json(
        "/internal/v1/events",
        event_envelope(event),
        operation="notifications.events.accept",
        expected_statuses={202, 409},
        request_id=request_id,
    )
    event.delivered_at = datetime.now(UTC)
    event.next_attempt_at = None
    event.last_error_code = None
    return response.status_code


def _utc(value: datetime) -> datetime:
    return value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)


async def deliver_due_events(
    session: AsyncSession,
    model: type[OutboxEventColumns],
    client: Any,
    *,
    limit: int = 100,
) -> int:
    """Deliver due, undelivered events in order; failures get bounded retry state."""
    now = datetime.now(UTC)
    due = await session.scalars(
        select(model)
        .where(
            model.delivered_at.is_(None),
            model.dead_lettered_at.is_(None),
            model.next_attempt_at <= now,
        )
        .order_by(model.created_at)
        .limit(limit)
        .with_for_update(skip_locked=True)
    )
    delivered = 0
    for event in due:
        try:
            await deliver_outbox_event(event, client)
            delivered += 1
        except httpx.HTTPStatusError as error:
            record_delivery_failure(event, error_code=f"http_{error.response.status_code}")
        except (httpx.HTTPError, RuntimeError, ValueError):
            record_delivery_failure(event, error_code="transport_error")
    await session.commit()
    return delivered
