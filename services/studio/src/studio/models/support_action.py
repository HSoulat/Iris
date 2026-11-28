"""Local trace of owner support actions (FR-055 to FR-058). Identity's security log is the
audit record; this table serves idempotency and display."""

from datetime import datetime
from uuid import UUID, uuid4

from sqlalchemy import Boolean, CheckConstraint, DateTime, Index, String, Uuid, false, func
from sqlalchemy.orm import Mapped, mapped_column

from studio.models.base import Base

SUPPORT_ACTION_KINDS = ("booking_cancelled", "waitlist_moved", "waitlist_offered")


class SupportActionRecord(Base):
    """One owner support action on a booking or waitlist entry, with its required reason."""

    __tablename__ = "studio_support_action_records"
    __table_args__ = (
        CheckConstraint(
            "kind in ('booking_cancelled', 'waitlist_moved', 'waitlist_offered')",
            name="ck_studio_support_action_records_kind",
        ),
        CheckConstraint(
            "length(reason) BETWEEN 1 AND 500", name="ck_studio_support_action_records_reason"
        ),
        CheckConstraint(
            "NOT refund_override OR kind = 'booking_cancelled'",
            name="ck_studio_support_action_records_override",
        ),
        Index("ix_studio_support_action_records_target", "target_id", "created_at"),
    )

    id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid4)
    kind: Mapped[str] = mapped_column(String(32), nullable=False)
    target_id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), nullable=False)
    reason: Mapped[str] = mapped_column(String(500), nullable=False)
    refund_override: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=false()
    )
    actor_user_id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
