"""Single-studio configuration persisted by the studio service."""

from datetime import datetime
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import (
    JSON,
    Boolean,
    CheckConstraint,
    DateTime,
    SmallInteger,
    String,
    Text,
    UniqueConstraint,
    func,
    true,
)
from sqlalchemy.orm import Mapped, mapped_column

from studio.models.base import Base


class Studio(Base):
    """Public studio profile and locale configuration; exactly one row is allowed."""

    __tablename__ = "studio_profiles"
    __table_args__ = (
        CheckConstraint("singleton_key = 1", name="ck_studio_profiles_singleton"),
        CheckConstraint(
            "currency = upper(currency) AND length(currency) = 3",
            name="ck_studio_profiles_currency",
        ),
        UniqueConstraint("singleton_key", name="uq_studio_profiles_singleton"),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    singleton_key: Mapped[int] = mapped_column(
        SmallInteger, nullable=False, default=1, server_default="1"
    )
    name: Mapped[str] = mapped_column(String(160), nullable=False)
    description: Mapped[str] = mapped_column(Text, nullable=False, default="")
    timezone: Mapped[str] = mapped_column(String(64), nullable=False)
    # The interface always opens in French (FR-047).
    default_language: Mapped[str] = mapped_column(
        String(32), nullable=False, default="fr", server_default="fr"
    )
    currency: Mapped[str] = mapped_column(String(3), nullable=False)
    # Switch for the secondary (English) language across the app (feature 007, FR-021).
    secondary_language_enabled: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default=true()
    )
    location: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now()
    )
