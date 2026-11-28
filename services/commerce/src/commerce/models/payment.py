"""Payments (one per checkout), refunds, and deduplicated provider events."""

import os
import secrets
from datetime import UTC, date, datetime
from uuid import UUID, uuid4

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    UniqueConstraint,
    Uuid,
    false,
    func,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from commerce.models.base import Base

_ACTIVE_CHECKOUT = "status IN ('pending', 'confirmed', 'partially_refunded')"

# A VAT snapshot is exempt (no rate) or registered with 1..10,000 basis points (FR-053).
# CHECK passes on NULL, so the rate test states IS NOT NULL explicitly.
VAT_SNAPSHOT_CHECK = (
    "(vat_status = 'exempt' AND vat_rate_bp IS NULL) OR "
    "(vat_status = 'registered' AND vat_rate_bp IS NOT NULL AND vat_rate_bp BETWEEN 1 AND 10000)"
)


def default_timezone() -> str:
    """Interim studio time zone for new transactions until T089 reads it from studio (FR-068)."""
    return os.environ.get("COMMERCE_BACKFILL_TIMEZONE", "Europe/Paris")


def new_reference(prefix: str, at: datetime | None = None) -> str:
    """Human-readable reference such as PAY-20261014-3FA9C1 (data model)."""
    day = (at or datetime.now(UTC)).strftime("%Y%m%d")
    return f"{prefix}-{day}-{secrets.token_hex(3).upper()}"


class Payment(Base):
    """A single provider checkout for a class booking or pass purchase; no card data."""

    __tablename__ = "commerce_payments"
    __table_args__ = (
        CheckConstraint(
            "purchase_type in ('class_booking', 'session_pass')",
            name="ck_commerce_payments_purchase_type",
        ),
        CheckConstraint(
            "status in ('pending', 'confirmed', 'failed', 'cancelled', 'partially_refunded', "
            "'refunded')",
            name="ck_commerce_payments_status",
        ),
        CheckConstraint(
            "settlement_status IS NULL OR settlement_status in ('pending', 'confirmed', "
            "'released', 'rejected')",
            name="ck_commerce_payments_settlement_status",
        ),
        CheckConstraint("amount_minor >= 0", name="ck_commerce_payments_amount"),
        CheckConstraint(VAT_SNAPSHOT_CHECK, name="ck_commerce_payments_vat"),
        UniqueConstraint("provider", "provider_payment_id", name="uq_commerce_payments_provider"),
        UniqueConstraint("reference", name="uq_commerce_payments_reference"),
        UniqueConstraint(
            "student_user_id", "idempotency_key", name="uq_commerce_payments_idempotency"
        ),
        Index(
            "uq_commerce_payments_active_purchase",
            "purchase_type",
            "purchase_reference",
            unique=True,
            postgresql_where=text(_ACTIVE_CHECKOUT + " AND purchase_type = 'class_booking'"),
            sqlite_where=text(_ACTIVE_CHECKOUT + " AND purchase_type = 'class_booking'"),
        ),
        Index("ix_commerce_payments_settlement_due", "settlement_status"),
        Index("ix_commerce_payments_local_date", "local_date"),
    )

    id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid4)
    student_user_id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), nullable=False)
    purchase_type: Mapped[str] = mapped_column(String(32), nullable=False)
    purchase_reference: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), nullable=False)
    provider: Mapped[str] = mapped_column(String(32), nullable=False)
    provider_payment_id: Mapped[str | None] = mapped_column(String(255))
    provider_redirect_url: Mapped[str | None] = mapped_column(String(2048))
    amount_minor: Mapped[int] = mapped_column(Integer, nullable=False)
    discount_minor: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default="0"
    )
    currency: Mapped[str] = mapped_column(String(3), nullable=False)
    status: Mapped[str] = mapped_column(String(24), nullable=False, default="pending")
    settlement_status: Mapped[str | None] = mapped_column(String(16))
    idempotency_key: Mapped[str] = mapped_column(String(128), nullable=False)
    # Feature 002 report fields. T089 sets the VAT snapshot, confirmation date, and studio
    # time zone explicitly; the defaults keep creation valid until then.
    reference: Mapped[str] = mapped_column(
        String(32), nullable=False, default=lambda: new_reference("PAY")
    )
    confirmed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    vat_status: Mapped[str] = mapped_column(String(16), nullable=False, default="exempt")
    vat_rate_bp: Mapped[int | None] = mapped_column(Integer)
    local_timezone: Mapped[str] = mapped_column(
        String(64), nullable=False, default=default_timezone
    )
    local_date: Mapped[date | None] = mapped_column(Date)
    # Snapshot of what was bought, taken at checkout so later renames never change a past
    # report (research §21). NULL on payments that predate the snapshot.
    item_title: Mapped[str | None] = mapped_column(String(200))
    item_title_en: Mapped[str | None] = mapped_column(String(200))
    item_starts_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now()
    )


class Refund(Base):
    """A refund to the original payment method, made idempotent by a stable key."""

    __tablename__ = "commerce_refunds"
    __table_args__ = (
        CheckConstraint(
            "reason in ('student_cancellation', 'class_cancellation', "
            "'late_payment_after_reservation_expiry', 'unused_pass', 'owner_partial')",
            name="ck_commerce_refunds_reason",
        ),
        CheckConstraint(VAT_SNAPSHOT_CHECK, name="ck_commerce_refunds_vat"),
        CheckConstraint(
            "(note IS NULL OR length(note) BETWEEN 1 AND 500) AND "
            "(reason <> 'owner_partial' OR note IS NOT NULL)",
            name="ck_commerce_refunds_note",
        ),
        CheckConstraint(
            "status in ('pending', 'succeeded', 'failed')", name="ck_commerce_refunds_status"
        ),
        CheckConstraint("amount_minor > 0", name="ck_commerce_refunds_amount"),
        Index("ix_commerce_refunds_payment", "payment_id"),
        Index("ix_commerce_refunds_retry", "status", "next_attempt_at"),
        Index("ix_commerce_refunds_local_date", "local_date"),
    )

    id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid4)
    payment_id: Mapped[UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("commerce_payments.id"), nullable=False
    )
    amount_minor: Mapped[int] = mapped_column(Integer, nullable=False)
    reason: Mapped[str] = mapped_column(String(48), nullable=False)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="pending")
    provider_refund_id: Mapped[str | None] = mapped_column(String(255))
    idempotency_key: Mapped[str] = mapped_column(String(128), nullable=False, unique=True)
    attempts: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    next_attempt_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    last_error_code: Mapped[str | None] = mapped_column(String(64))
    # Feature 002: owner override and partial-refund note (FR-056, FR-066); VAT and dates
    # copied from the payment and set on success by T089.
    policy_override: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=false()
    )
    note: Mapped[str | None] = mapped_column(String(500))
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    vat_status: Mapped[str] = mapped_column(String(16), nullable=False, default="exempt")
    vat_rate_bp: Mapped[int | None] = mapped_column(Integer)
    local_timezone: Mapped[str] = mapped_column(
        String(64), nullable=False, default=default_timezone
    )
    local_date: Mapped[date | None] = mapped_column(Date)
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now()
    )


class ProviderEvent(Base):
    """Verified provider events recorded once per provider event ID (replay protection)."""

    __tablename__ = "commerce_provider_events"
    __table_args__ = (
        UniqueConstraint("provider", "provider_event_id", name="uq_commerce_provider_events"),
    )

    id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid4)
    provider: Mapped[str] = mapped_column(String(32), nullable=False)
    provider_event_id: Mapped[str] = mapped_column(String(255), nullable=False)
    event_type: Mapped[str] = mapped_column(String(64), nullable=False)
    received_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
