"""Student class bookings, including short-lived pending capacity reservations."""

from datetime import datetime
from uuid import UUID, uuid4

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    Uuid,
    func,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from studio.models.base import Base

ACTIVE_BOOKING_STATUSES = ("pending_payment", "confirmed")
_ACTIVE_PREDICATE = "status IN ('pending_payment', 'confirmed')"


class Booking(Base):
    """One student's place in one class; at most one active booking per student/class."""

    __tablename__ = "studio_bookings"
    __table_args__ = (
        CheckConstraint(
            "status in ('pending_payment', 'confirmed', 'cancelled', 'attended', 'absent', "
            "'expired')",
            name="ck_studio_bookings_status",
        ),
        CheckConstraint(
            "status <> 'pending_payment' OR expires_at IS NOT NULL",
            name="ck_studio_bookings_pending_expiry",
        ),
        CheckConstraint(
            "settlement_type IS NULL OR settlement_type in ('free', 'payment', 'pass')",
            name="ck_studio_bookings_settlement_type",
        ),
        CheckConstraint("version > 0", name="ck_studio_bookings_version"),
        Index(
            "uq_studio_bookings_active_student_class",
            "class_session_id",
            "student_user_id",
            unique=True,
            postgresql_where=text(_ACTIVE_PREDICATE),
            sqlite_where=text(_ACTIVE_PREDICATE),
        ),
        Index(
            "uq_studio_bookings_student_idempotency",
            "student_user_id",
            "idempotency_key",
            unique=True,
        ),
        Index("ix_studio_bookings_class_status", "class_session_id", "status"),
        Index("ix_studio_bookings_student_created", "student_user_id", "created_at", "id"),
        Index("ix_studio_bookings_pending_expiry", "status", "expires_at"),
    )

    id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid4)
    class_session_id: Mapped[UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("studio_class_sessions.id"), nullable=False
    )
    student_user_id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), nullable=False)
    status: Mapped[str] = mapped_column(String(24), nullable=False)
    price_minor: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    currency: Mapped[str] = mapped_column(String(3), nullable=False)
    settlement_type: Mapped[str | None] = mapped_column(String(16), nullable=True)
    payment_reference: Mapped[UUID | None] = mapped_column(Uuid(as_uuid=True), nullable=True)
    pass_reference: Mapped[UUID | None] = mapped_column(Uuid(as_uuid=True), nullable=True)
    settlement_idempotency_key: Mapped[str | None] = mapped_column(String(128), nullable=True)
    idempotency_key: Mapped[str] = mapped_column(String(128), nullable=False)
    expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    confirmed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    cancelled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    cancel_reason: Mapped[str | None] = mapped_column(String(64), nullable=True)
    cancellation_outcome: Mapped[str | None] = mapped_column(String(64), nullable=True)
    cancel_idempotency_key: Mapped[str | None] = mapped_column(String(128), nullable=True)
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now()
    )
