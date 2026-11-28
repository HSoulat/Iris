"""Studio VAT setting with its history (FR-053). Rows are append-only; the latest row whose
`effective_from` is not in the future applies to new payments."""

from datetime import datetime
from uuid import UUID, uuid4

from sqlalchemy import CheckConstraint, DateTime, Index, Integer, String, Uuid, func
from sqlalchemy.orm import Mapped, mapped_column

from commerce.models.base import Base


class VatSetting(Base):
    """Exempt, or registered with one rate in basis points (2000 = 20 %)."""

    __tablename__ = "commerce_vat_settings"
    __table_args__ = (
        CheckConstraint(
            "(status = 'exempt' AND rate_bp IS NULL) OR "
            "(status = 'registered' AND rate_bp IS NOT NULL AND rate_bp BETWEEN 1 AND 10000)",
            name="ck_commerce_vat_settings_rate",
        ),
        Index("ix_commerce_vat_settings_effective", "effective_from"),
    )

    id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid4)
    status: Mapped[str] = mapped_column(String(16), nullable=False)
    rate_bp: Mapped[int | None] = mapped_column(Integer)
    effective_from: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    set_by_user_id: Mapped[UUID | None] = mapped_column(Uuid(as_uuid=True))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
