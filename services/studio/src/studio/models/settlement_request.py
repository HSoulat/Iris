"""Durable, idempotent compensation requests from Studio to Commerce."""

from datetime import datetime
from uuid import UUID, uuid4

from sqlalchemy import Boolean, CheckConstraint, DateTime, Index, Integer, String, Uuid, false, func
from sqlalchemy.orm import Mapped, mapped_column

from studio.models.base import Base


class SettlementRequest(Base):
    """A refund or pass-restore request committed with the cancellation that caused it."""

    __tablename__ = "studio_settlement_requests"
    __table_args__ = (
        CheckConstraint(
            "reason in ('student_cancellation', 'class_cancellation')",
            name="ck_studio_settlement_requests_reason",
        ),
        CheckConstraint(
            "compensation in ('refund_payment', 'restore_pass_session', 'none')",
            name="ck_studio_settlement_requests_compensation",
        ),
        CheckConstraint(
            "status in ('pending', 'accepted', 'failed')",
            name="ck_studio_settlement_requests_status",
        ),
        Index("ix_studio_settlement_requests_due", "status", "next_attempt_at"),
    )

    id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid4)
    booking_id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), nullable=False)
    class_cancellation_id: Mapped[UUID | None] = mapped_column(Uuid(as_uuid=True))
    reason: Mapped[str] = mapped_column(String(32), nullable=False)
    compensation: Mapped[str] = mapped_column(String(32), nullable=False)
    idempotency_key: Mapped[str] = mapped_column(String(128), nullable=False, unique=True)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="pending")
    attempts: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    next_attempt_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    last_error_code: Mapped[str | None] = mapped_column(String(64))
    # The owner chose "refund anyway" inside 24 hours (FR-056); commerce records it on the refund.
    policy_override: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=false()
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now()
    )
