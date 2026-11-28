"""Device registrations, preferences, delivery attempts, and realtime tickets."""

from datetime import datetime
from uuid import UUID, uuid4

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    DateTime,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    Uuid,
    func,
)
from sqlalchemy.orm import Mapped, mapped_column

from notifications.models.base import Base


class DeviceRegistration(Base):
    """A native push registration; the provider token is encrypted at rest."""

    __tablename__ = "notifications_device_registrations"
    __table_args__ = (
        CheckConstraint("platform in ('ios', 'android')", name="ck_notifications_device_platform"),
        Index("ix_notifications_devices_user", "user_id", "revoked_at"),
    )

    id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid4)
    user_id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), nullable=False)
    platform: Mapped[str] = mapped_column(String(16), nullable=False)
    push_provider: Mapped[str] = mapped_column(String(32), nullable=False)
    provider_token_encrypted: Mapped[str] = mapped_column(Text, nullable=False)
    provider_token_digest: Mapped[str] = mapped_column(String(64), nullable=False, unique=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    last_seen_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class NotificationPreference(Base):
    """Per-user opt-in/out for optional categories and channels."""

    __tablename__ = "notifications_preferences"
    __table_args__ = (
        CheckConstraint("channel in ('push', 'email')", name="ck_notifications_pref_channel"),
        UniqueConstraint("user_id", "category", "channel", name="uq_notifications_preference"),
    )

    id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid4)
    user_id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), nullable=False)
    category: Mapped[str] = mapped_column(String(64), nullable=False)
    channel: Mapped[str] = mapped_column(String(16), nullable=False)
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now()
    )


class NotificationDelivery(Base):
    """One recipient/channel/template attempt per event; the unique key makes retries safe."""

    __tablename__ = "notifications_deliveries"
    __table_args__ = (
        CheckConstraint("channel in ('push', 'email')", name="ck_notifications_delivery_channel"),
        CheckConstraint(
            "status in ('pending', 'sent', 'failed', 'suppressed')",
            name="ck_notifications_delivery_status",
        ),
        CheckConstraint("language in ('fr', 'en')", name="ck_notifications_delivery_language"),
        UniqueConstraint(
            "event_id",
            "recipient_user_id",
            "channel",
            "template_key",
            name="uq_notifications_delivery",
        ),
        Index("ix_notifications_delivery_due", "status", "next_attempt_at"),
    )

    id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid4)
    event_id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), nullable=False)
    recipient_user_id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), nullable=False)
    channel: Mapped[str] = mapped_column(String(16), nullable=False)
    template_key: Mapped[str] = mapped_column(String(64), nullable=False)
    resource_reference: Mapped[str | None] = mapped_column(String(200))
    # The recipient's saved language at creation; French when none (FR-046, FR-048).
    language: Mapped[str] = mapped_column(
        String(2), nullable=False, default="fr", server_default="fr"
    )
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="pending")
    attempt_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    next_attempt_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    last_error: Mapped[str | None] = mapped_column(String(64))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now()
    )


class RealtimeTicket(Base):
    """A single-use, 30-second event-connection ticket stored only as a digest."""

    __tablename__ = "notifications_realtime_tickets"

    id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid4)
    ticket_digest: Mapped[str] = mapped_column(String(64), nullable=False, unique=True)
    user_id: Mapped[UUID | None] = mapped_column(Uuid(as_uuid=True))
    roles: Mapped[str] = mapped_column(String(64), nullable=False, default="")
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    consumed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
