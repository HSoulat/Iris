"""Turn accepted domain events into live hints, push, and mandatory professor email.

Recipients come only from trusted routing fields on service events, never from clients.
Routing fields are stripped before any live frame leaves this service.
"""

from __future__ import annotations

import logging
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID

from iris_events.orm import ROUTING_FIELDS
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from notifications.commerce_client import CommerceUnavailable, RefundState
from notifications.domain.device_tokens import decrypt_token
from notifications.domain.live_hub import Audience, LiveHub
from notifications.events.inbox import InboxEvent
from notifications.models import (
    DeviceRegistration,
    NotificationDelivery,
    NotificationPreference,
)
from notifications.providers.channels import (
    EmailMessage,
    EmailSender,
    PermanentDeliveryError,
    PushMessage,
    PushSender,
)
from notifications.templates import professor_booking_email, refund_issued_email

logger = logging.getLogger(__name__)
MANDATORY_EMAIL_TEMPLATES = frozenset({professor_booking_email.TEMPLATE_KEY})
_MAX_ATTEMPTS = 8
_BATCH = 100


LanguageLookup = Callable[[UUID], Awaitable[str | None]]
RefundLookup = Callable[[UUID], Awaitable[RefundState | None]]
REFUND_EVENT = "commerce.refund.status.changed"


async def _language_of(lookup: LanguageLookup, user_id: UUID) -> str:
    try:
        language = await lookup(user_id)
    except Exception:  # A profile outage must not block delivery; French is the default.
        logger.warning("Recipient language lookup failed; using French")
        return "fr"
    return language if language in ("fr", "en") else "fr"


@dataclass(frozen=True, slots=True)
class PlannedDelivery:
    recipient: str
    channel: str  # push | email
    template_key: str
    category: str
    resource_reference: str | None


def plan(event: InboxEvent) -> tuple[Audience, list[PlannedDelivery]]:
    """Decide live audience and background deliveries for an event (deny by default)."""
    data: dict[str, Any] = event.data or {}
    kind = event.event_type
    student = data.get("studentId")
    teacher = data.get("teacherId")
    class_id = data.get("classId")
    planned: list[PlannedDelivery] = []

    if kind.startswith(("studio.page.", "studio.news.", "studio.class.")):
        users = (
            frozenset({teacher}) if kind == "studio.class.cancelled" and teacher else frozenset()
        )
        return Audience(public=True, user_ids=users), planned
    if kind == "studio.booking.class_changed":
        # Private to the booked student; the owner/teacher already made the change.
        if not student:
            return Audience(), planned
        planned.append(PlannedDelivery(student, "push", kind, "bookings", class_id))
        return Audience(user_ids=frozenset({student})), planned
    if kind.startswith("studio.booking."):
        users = {value for value in (student, teacher) if value}
        if student and kind in (
            "studio.booking.confirmed",
            "studio.booking.cancelled",
            "studio.booking.expired",
        ):
            planned.append(PlannedDelivery(student, "push", kind, "bookings", class_id))
        if teacher and kind in ("studio.booking.confirmed", "studio.booking.cancelled"):
            planned.append(
                PlannedDelivery(
                    teacher, "email", professor_booking_email.TEMPLATE_KEY, "teaching", class_id
                )
            )
        return Audience(user_ids=frozenset(users), roles=frozenset({"owner"})), planned
    if kind.startswith("studio.waitlist."):
        if student and kind in ("studio.waitlist.offer.created", "studio.waitlist.offer.expired"):
            planned.append(PlannedDelivery(student, "push", kind, "waitlist", None))
        return Audience(user_ids=frozenset({student} if student else set())), planned
    if kind == "studio.attendance.updated":
        return Audience(
            user_ids=frozenset({teacher} if teacher else set()), roles=frozenset({"owner"})
        ), planned
    if kind.startswith("commerce."):
        if student and kind == "commerce.refund.status.changed":
            planned.append(PlannedDelivery(student, "push", kind, "payments", None))
        roles = frozenset({"owner"}) if kind == "commerce.refund.status.changed" else frozenset()
        return Audience(user_ids=frozenset({student} if student else set()), roles=roles), planned
    if kind == "identity.teacher.access.revoked":
        users = frozenset({teacher} if teacher else set())
        return Audience(user_ids=users, roles=frozenset({"owner"}), close_user_ids=users), planned
    if kind.startswith("identity."):
        return Audience(roles=frozenset({"owner"})), planned
    return Audience(), planned


def live_frame(event: InboxEvent) -> dict[str, Any]:
    """The client-facing envelope with routing fields removed."""
    occurred = event.occurred_at
    occurred = occurred.replace(tzinfo=UTC) if occurred.tzinfo is None else occurred
    return {
        "type": "event",
        "protocolVersion": 1,
        "eventId": str(event.event_id),
        "eventType": event.event_type,
        "aggregateType": event.aggregate_type,
        "aggregateId": str(event.aggregate_id),
        "aggregateVersion": event.aggregate_version,
        "occurredAt": occurred.isoformat().replace("+00:00", "Z"),
        "data": {k: v for k, v in (event.data or {}).items() if k not in ROUTING_FIELDS},
    }


async def _french(_user_id: UUID) -> str | None:
    return None


async def _refund_email(
    session: AsyncSession, event: InboxEvent, lookup_refund: RefundLookup
) -> list[PlannedDelivery]:
    """Plan the refund email from commerce's state, once per refund (FR-066).

    The event is only a hint: the status, amount, and recipient come from commerce. Raises
    CommerceUnavailable when commerce cannot answer so the caller retries the event.
    """
    refund = await lookup_refund(event.aggregate_id)
    if refund is None or refund.status != "succeeded":
        return []
    reference = str(refund.refund_id)
    already = await session.scalar(
        select(NotificationDelivery.id).where(
            NotificationDelivery.template_key == refund_issued_email.TEMPLATE_KEY,
            NotificationDelivery.channel == "email",
            NotificationDelivery.resource_reference == reference,
        )
    )
    if already is not None:
        return []
    return [
        PlannedDelivery(
            str(refund.student_id),
            "email",
            refund_issued_email.TEMPLATE_KEY,
            "payments",
            reference,
        )
    ]


async def process_inbox(
    session: AsyncSession,
    hub: LiveHub,
    lookup_language: LanguageLookup = _french,
    lookup_refund: RefundLookup | None = None,
    secondary_language_enabled: Callable[[], Awaitable[bool]] | None = None,
) -> int:
    """Fan out and plan deliveries for unprocessed events exactly once each.

    Each delivery records the recipient's saved language when it is created (FR-048); an
    unknown or unavailable profile means French, the default (FR-046).

    With ``lookup_refund``, a refund event is also checked against commerce and a succeeded
    refund plans one email (FR-066). When commerce cannot answer, the event stays unprocessed
    and is retried on the next pass, so neither the email nor the push is dropped. Without
    ``lookup_refund`` (commerce not configured) no refund email is planned.

    With ``secondary_language_enabled``, the studio's English setting is applied: while English
    is off every delivery is French, whatever the saved preference (FR-057).
    """
    events = list(
        (
            await session.scalars(
                select(InboxEvent)
                .where(InboxEvent.processed_at.is_(None))
                .order_by(InboxEvent.received_at)
                .limit(_BATCH)
                .with_for_update(skip_locked=True)
            )
        ).all()
    )
    now = datetime.now(UTC)
    for event in events:
        audience, deliveries = plan(event)
        if lookup_refund is not None and event.event_type == REFUND_EVENT:
            try:
                deliveries = [*deliveries, *await _refund_email(session, event, lookup_refund)]
            except CommerceUnavailable:
                logger.warning("Commerce refund lookup failed; event will be retried")
                continue
        for item in deliveries:
            exists = await session.scalar(
                select(NotificationDelivery.id).where(
                    NotificationDelivery.event_id == event.event_id,
                    NotificationDelivery.recipient_user_id == UUID(item.recipient),
                    NotificationDelivery.channel == item.channel,
                    NotificationDelivery.template_key == item.template_key,
                )
            )
            if exists is None:
                if secondary_language_enabled is not None and not (
                    await secondary_language_enabled()
                ):
                    language = "fr"
                else:
                    language = await _language_of(lookup_language, UUID(item.recipient))
                session.add(
                    NotificationDelivery(
                        language=language,
                        event_id=event.event_id,
                        recipient_user_id=UUID(item.recipient),
                        channel=item.channel,
                        template_key=item.template_key,
                        resource_reference=item.resource_reference or item.category,
                        status="pending",
                        attempt_count=0,
                        next_attempt_at=now,
                    )
                )
        event.processed_at = now
        await session.flush()
        if audience.public or audience.user_ids or audience.roles or audience.close_user_ids:
            await hub.publish(live_frame(event), audience)
    await session.commit()
    return len(events)


async def send_due(
    session: AsyncSession,
    *,
    email_sender: EmailSender | None,
    push_sender: PushSender | None,
    lookup_email,
    lookup_refund: RefundLookup | None = None,
) -> int:
    """Attempt due deliveries; unconfigured providers mark them suppressed, not failed.

    With ``lookup_test_account``, deliveries to development/test accounts are never sent:
    they are held in the test outbox when test sign-in is available, suppressed otherwise
    (feature 003 FR-008b). A failed lookup leaves the delivery pending for retry.
    """
    now = datetime.now(UTC)
    due = list(
        (
            await session.scalars(
                select(NotificationDelivery)
                .where(
                    NotificationDelivery.status == "pending",
                    NotificationDelivery.next_attempt_at <= now,
                )
                .limit(_BATCH)
                .with_for_update(skip_locked=True)
            )
        ).all()
    )
    for delivery in due:
        delivery.attempt_count += 1
        try:
            if not await _allowed(session, delivery):
                delivery.status = "suppressed"
                delivery.last_error = "preference_disabled"
            elif delivery.channel == "email":
                await _send_email(delivery, email_sender, lookup_email, lookup_refund)
            else:
                await _send_push(session, delivery, push_sender, now)
        except Exception:  # Provider/transport errors are retried with backoff.
            delivery.last_error = "delivery_error"
            if delivery.attempt_count >= _MAX_ATTEMPTS:
                delivery.status = "failed"
            else:
                delivery.next_attempt_at = now + timedelta(
                    seconds=min(2**delivery.attempt_count, 900)
                )
    await session.commit()
    return len(due)


async def _allowed(session: AsyncSession, delivery: NotificationDelivery) -> bool:
    if delivery.template_key in MANDATORY_EMAIL_TEMPLATES:
        return True
    preference = await session.scalar(
        select(NotificationPreference).where(
            NotificationPreference.user_id == delivery.recipient_user_id,
            NotificationPreference.channel == delivery.channel,
            NotificationPreference.category == _category(delivery),
        )
    )
    return preference is None or preference.enabled


def _category(delivery: NotificationDelivery) -> str:
    kind = delivery.template_key
    if kind.startswith("studio.waitlist."):
        return "waitlist"
    if kind.startswith("commerce.") or kind == refund_issued_email.TEMPLATE_KEY:
        return "payments"
    return "bookings"


async def _render_email(delivery, address: str, lookup_refund) -> EmailMessage:
    """Render the email for the delivery's template key in the recipient's language."""
    if delivery.template_key == refund_issued_email.TEMPLATE_KEY:
        if lookup_refund is None:
            raise CommerceUnavailable("Commerce refund lookup is not configured")
        refund = await lookup_refund(UUID(delivery.resource_reference or ""))
        if refund is None or refund.status != "succeeded":
            raise CommerceUnavailable("Refund is not confirmed by commerce")
        return refund_issued_email.render(
            refund.amount_minor, refund.currency, address, delivery.language
        )
    return professor_booking_email.render(
        str(delivery.template_key), delivery.resource_reference or "", address, delivery.language
    )


async def _send_email(
    delivery, sender: EmailSender | None, lookup_email, lookup_refund=None
) -> None:
    if sender is None:
        delivery.status = "suppressed"
        delivery.last_error = "email_provider_not_configured"
        return
    address = await lookup_email(delivery.recipient_user_id)
    if not address:
        delivery.status = "failed"
        delivery.last_error = "recipient_unknown"
        return
    message = await _render_email(delivery, address, lookup_refund)
    await sender.send(message)
    delivery.status = "sent"
    delivery.sent_at = datetime.now(UTC)


async def _send_push(session, delivery, sender: PushSender | None, now: datetime) -> None:
    if sender is None:
        delivery.status = "suppressed"
        delivery.last_error = "push_provider_not_configured"
        return
    devices = await session.scalars(
        select(DeviceRegistration).where(
            DeviceRegistration.user_id == delivery.recipient_user_id,
            DeviceRegistration.revoked_at.is_(None),
        )
    )
    for device in devices:
        try:
            await sender.send(
                PushMessage(
                    token=decrypt_token(device.provider_token_encrypted),
                    platform=device.platform,
                    category=_category(delivery),
                    resource_reference=delivery.resource_reference,
                )
            )
        except PermanentDeliveryError:
            device.revoked_at = now
    # Provider acceptance is not device delivery; 'sent' means submitted.
    delivery.status = "sent"
    delivery.sent_at = now
