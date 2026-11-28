"""Owner bookkeeping corrections (FR-067): immutable, moving no money. PostgreSQL refuses
UPDATE and DELETE through a trigger (migration 0004); no code path updates or deletes them."""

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
    UniqueConstraint,
    Uuid,
)
from sqlalchemy.orm import Mapped, mapped_column

from commerce.models.base import Base
from commerce.models.payment import VAT_SNAPSHOT_CHECK


class FinanceAdjustment(Base):
    """A signed correction line referencing the original payment, with its VAT snapshot."""

    __tablename__ = "commerce_finance_adjustments"
    __table_args__ = (
        CheckConstraint("amount_minor <> 0", name="ck_commerce_finance_adjustments_amount"),
        CheckConstraint(
            "length(reason) BETWEEN 1 AND 500", name="ck_commerce_finance_adjustments_reason"
        ),
        CheckConstraint(VAT_SNAPSHOT_CHECK, name="ck_commerce_finance_adjustments_vat"),
        CheckConstraint(
            "idempotency_key IS NULL OR length(idempotency_key) BETWEEN 16 AND 128",
            name="ck_commerce_finance_adjustments_key",
        ),
        UniqueConstraint("reference", name="uq_commerce_finance_adjustments_reference"),
        UniqueConstraint("idempotency_key", name="uq_commerce_finance_adjustments_key"),
        Index("ix_commerce_finance_adjustments_local_date", "local_date"),
        Index("ix_commerce_finance_adjustments_payment", "payment_id"),
    )

    id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid4)
    reference: Mapped[str] = mapped_column(String(32), nullable=False)
    payment_id: Mapped[UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("commerce_payments.id"), nullable=False
    )
    amount_minor: Mapped[int] = mapped_column(Integer, nullable=False)
    reason: Mapped[str] = mapped_column(String(500), nullable=False)
    vat_status: Mapped[str] = mapped_column(String(16), nullable=False)
    vat_rate_bp: Mapped[int | None] = mapped_column(Integer)
    local_timezone: Mapped[str] = mapped_column(String(64), nullable=False)
    local_date: Mapped[date] = mapped_column(Date, nullable=False)
    recorded_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    recorded_by_user_id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), nullable=False)
    # Makes a retried recording return the original line; NULL on rows that predate the key.
    idempotency_key: Mapped[str | None] = mapped_column(String(128))
