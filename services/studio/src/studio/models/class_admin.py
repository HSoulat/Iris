"""Class change proposals, attendance records, and class cancellation workflows."""

from datetime import datetime
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import (
    JSON,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    Uuid,
    func,
)
from sqlalchemy.orm import Mapped, mapped_column

from studio.models.base import Base


class ClassChangeProposal(Base):
    """A reviewed change to a booked class, applied only after explicit confirmation."""

    __tablename__ = "studio_class_change_proposals"
    __table_args__ = (
        CheckConstraint(
            "status in ('pending_confirmation', 'confirmed', 'rejected')",
            name="ck_studio_change_proposals_status",
        ),
        Index("ix_studio_change_proposals_class", "class_session_id", "status"),
    )

    id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid4)
    class_session_id: Mapped[UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("studio_class_sessions.id"), nullable=False
    )
    changes: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False)
    base_version: Mapped[int] = mapped_column(Integer, nullable=False)
    affected_booking_count: Mapped[int] = mapped_column(Integer, nullable=False)
    status: Mapped[str] = mapped_column(String(24), nullable=False, default="pending_confirmation")
    proposed_by_user_id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), nullable=False)
    confirmed_by_user_id: Mapped[UUID | None] = mapped_column(Uuid(as_uuid=True))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now()
    )


class AttendanceRecord(Base):
    """Attended/absent outcome for one booking, recorded by the owner or assigned teacher."""

    __tablename__ = "studio_attendance_records"
    __table_args__ = (
        CheckConstraint(
            "status in ('attended', 'absent')", name="ck_studio_attendance_records_status"
        ),
    )

    id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid4)
    booking_id: Mapped[UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("studio_bookings.id"), nullable=False, unique=True
    )
    recorded_by_user_id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), nullable=False)
    status: Mapped[str] = mapped_column(String(16), nullable=False)
    recorded_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now()
    )


class ClassCancellation(Base):
    """The single cancellation workflow for a class and its compensation progress."""

    __tablename__ = "studio_class_cancellations"
    __table_args__ = (
        CheckConstraint(
            "status in ('processing', 'completed', 'failed')",
            name="ck_studio_class_cancellations_status",
        ),
    )

    id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid4)
    class_session_id: Mapped[UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("studio_class_sessions.id"), nullable=False, unique=True
    )
    initiated_by_user_id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), nullable=False)
    reason: Mapped[str] = mapped_column(String(500), nullable=False)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="processing")
    affected_booking_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    refund_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    pass_restoration_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    idempotency_key: Mapped[str] = mapped_column(String(128), nullable=False)
    last_error: Mapped[str | None] = mapped_column(String(64))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now()
    )
