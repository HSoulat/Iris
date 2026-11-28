"""Notifications-owned durable inbox with event-ID deduplication."""

from typing import Any

from iris_events.inbox import accept_inbox_event
from iris_events.orm import InboxEventColumns, inbox_table_args
from sqlalchemy.ext.asyncio import AsyncSession

from notifications.models.base import Base


class InboxEvent(Base, InboxEventColumns):
    """An event durably accepted by notifications, keyed by its source event ID."""

    __tablename__ = "notifications_inbox_events"
    __table_args__ = inbox_table_args("notifications")


async def accept_event(session: AsyncSession, event: dict[str, Any]) -> bool:
    """Persist an event once in the caller's transaction."""
    return await accept_inbox_event(session, InboxEvent, event)
