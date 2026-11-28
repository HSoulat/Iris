"""Name and email kept for a deleted student's payment records, only for financial reports,
until `retain_until` (account-deletion date + 10 years, FR-061); a daily purge removes them."""

from datetime import datetime
from uuid import UUID

from sqlalchemy import DateTime, Index, String, Uuid, func
from sqlalchemy.orm import Mapped, mapped_column

from commerce.models.base import Base


class PaymentPartySnapshot(Base):
    """Retained payer identity for one deleted student."""

    __tablename__ = "commerce_payment_party_snapshots"
    __table_args__ = (Index("ix_commerce_payment_party_snapshots_retain", "retain_until"),)

    student_user_id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    email: Mapped[str] = mapped_column(String(320), nullable=False)
    retain_until: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
