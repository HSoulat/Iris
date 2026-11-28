"""FIFO waitlist entries for full classes; waiting entries never reserve capacity."""

from datetime import datetime
from decimal import Decimal
from uuid import UUID, uuid4

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    Numeric,
    String,
    Uuid,
    false,
    func,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from studio.models.base import Base

ACTIVE_WAITLIST_STATUSES = ("waiting", "offered")
_ACTIVE_PREDICATE = "status IN ('waiting', 'offered')"


class WaitlistEntry(Base):
    """A student's queued request for a full class, promoted in (rank, created_at) order."""

    __tablename__ = "studio_waitlist_entries"
    __table_args__ = (
        CheckConstraint(
            "status in ('waiting', 'offered', 'converted', 'expired', 'withdrawn')",
            name="ck_studio_waitlist_entries_status",
        ),
        CheckConstraint(
            "status <> 'offered' OR (offered_booking_id IS NOT NULL "
            "AND offer_expires_at IS NOT NULL)",
            name="ck_studio_waitlist_entries_offer",
        ),
        CheckConstraint("version > 0", name="ck_studio_waitlist_entries_version"),
        Index(
            "uq_studio_waitlist_active_student_class",
            "class_session_id",
            "student_user_id",
            unique=True,
            postgresql_where=text(_ACTIVE_PREDICATE),
            sqlite_where=text(_ACTIVE_PREDICATE),
        ),
        Index("ix_studio_waitlist_fifo", "class_session_id", "status", "created_at", "id"),
        Index("ix_studio_waitlist_student_created", "student_user_id", "created_at", "id"),
        Index("ix_studio_waitlist_queue", "class_session_id", "rank", "created_at"),
    )

    id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid4)
    class_session_id: Mapped[UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("studio_class_sessions.id"), nullable=False
    )
    student_user_id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), nullable=False)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="waiting")
    offered_booking_id: Mapped[UUID | None] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("studio_bookings.id"), nullable=True
    )
    offer_expires_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    idempotency_key: Mapped[str] = mapped_column(String(128), nullable=False)
    # Queue order is (rank, created_at); an owner move assigns a rank between neighbours (FR-057).
    rank: Mapped[Decimal] = mapped_column(Numeric(24, 12), nullable=False)
    offered_by_owner: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=false()
    )
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now()
    )
