"""Student session passes, their immutable ledger, and pass-to-booking applications."""

from datetime import date, datetime
from uuid import UUID, uuid4

from sqlalchemy import (
    CheckConstraint,
    Date,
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

from commerce.models.base import Base
from commerce.models.payment import default_timezone


class PassOffer(Base):
    """Owner-managed session-pass product; only published offers can be purchased."""

    __tablename__ = "commerce_pass_offers"
    __table_args__ = (
        CheckConstraint(
            "status in ('draft', 'published', 'archived')", name="ck_commerce_pass_offers_status"
        ),
        CheckConstraint("session_count > 0", name="ck_commerce_pass_offers_sessions"),
        CheckConstraint("validity_days > 0", name="ck_commerce_pass_offers_validity"),
        CheckConstraint("price_minor >= 0", name="ck_commerce_pass_offers_price"),
        CheckConstraint(
            "currency = upper(currency) AND length(currency) = 3",
            name="ck_commerce_pass_offers_currency",
        ),
    )

    id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid4)
    name: Mapped[str] = mapped_column(String(160), nullable=False)
    description: Mapped[str] = mapped_column(String(2000), nullable=False, default="")
    session_count: Mapped[int] = mapped_column(Integer, nullable=False)
    validity_days: Mapped[int] = mapped_column(Integer, nullable=False)
    price_minor: Mapped[int] = mapped_column(Integer, nullable=False)
    currency: Mapped[str] = mapped_column(String(3), nullable=False)
    eligibility: Mapped[str] = mapped_column(String(32), nullable=False, default="all_students")
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="draft")
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    created_by: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now()
    )


class StudentPass(Base):
    """A pass owned by one student; its balance is derived from ledger entries only."""

    __tablename__ = "commerce_student_passes"
    __table_args__ = (
        CheckConstraint(
            "status in ('active', 'exhausted', 'expired', 'refunded', 'revoked')",
            name="ck_commerce_student_passes_status",
        ),
        CheckConstraint("expires_at > valid_from", name="ck_commerce_student_passes_validity"),
        Index("ix_commerce_student_passes_student", "student_user_id", "status"),
    )

    id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid4)
    offer_id: Mapped[UUID | None] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("commerce_pass_offers.id")
    )
    student_user_id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), nullable=False)
    payment_id: Mapped[UUID | None] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("commerce_payments.id"), unique=True
    )
    purchased_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    valid_from: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="active")
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now()
    )


class PassLedgerEntry(Base):
    """Append-only session movement; the idempotency key makes every write exactly-once."""

    __tablename__ = "commerce_pass_ledger_entries"
    __table_args__ = (
        CheckConstraint(
            "entry_type in ('grant', 'consume', 'restore', 'refund', 'adjustment')",
            name="ck_commerce_pass_ledger_entry_type",
        ),
        CheckConstraint(
            "(entry_type = 'grant' AND session_delta > 0) OR "
            "(entry_type = 'consume' AND session_delta = -1) OR "
            "(entry_type = 'restore' AND session_delta = 1) OR "
            "(entry_type = 'refund' AND session_delta <= 0) OR "
            "(entry_type = 'adjustment' AND session_delta <> 0)",
            name="ck_commerce_pass_ledger_delta",
        ),
        Index("ix_commerce_pass_ledger_pass", "student_pass_id", "created_at"),
        Index("ix_commerce_pass_ledger_local_date", "local_date"),
    )

    id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid4)
    student_pass_id: Mapped[UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("commerce_student_passes.id"), nullable=False
    )
    booking_reference: Mapped[UUID | None] = mapped_column(Uuid(as_uuid=True))
    class_cancellation_reference: Mapped[UUID | None] = mapped_column(Uuid(as_uuid=True))
    entry_type: Mapped[str] = mapped_column(String(16), nullable=False)
    session_delta: Mapped[int] = mapped_column(Integer, nullable=False)
    idempotency_key: Mapped[str] = mapped_column(String(160), nullable=False, unique=True)
    created_by: Mapped[str] = mapped_column(String(64), nullable=False)
    reason: Mapped[str | None] = mapped_column(String(64))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    # Studio time zone in force when the entry was written, and the local date it gives
    # (FR-068): a later zone change never moves the entry to another report period.
    local_timezone: Mapped[str] = mapped_column(
        String(64), nullable=False, default=default_timezone
    )
    local_date: Mapped[date] = mapped_column(Date, nullable=False)


_ACTIVE_APPLICATION = "status IN ('pending', 'confirmed')"


class PassApplication(Base):
    """One pass-to-booking settlement; its ID scopes the consume/restore idempotency keys."""

    __tablename__ = "commerce_pass_applications"
    __table_args__ = (
        CheckConstraint(
            "status in ('pending', 'confirmed', 'rejected', 'restored')",
            name="ck_commerce_pass_applications_status",
        ),
        Index(
            "uq_commerce_pass_applications_active_booking",
            "booking_id",
            unique=True,
            postgresql_where=text(_ACTIVE_APPLICATION),
            sqlite_where=text(_ACTIVE_APPLICATION),
        ),
        Index(
            "uq_commerce_pass_applications_idempotency",
            "student_user_id",
            "idempotency_key",
            unique=True,
        ),
    )

    id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid4)
    booking_id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), nullable=False)
    student_pass_id: Mapped[UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("commerce_student_passes.id"), nullable=False
    )
    student_user_id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), nullable=False)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="pending")
    idempotency_key: Mapped[str] = mapped_column(String(128), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now()
    )
