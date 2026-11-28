"""Owner-managed class levels (FR-064, FR-065): presentation and filtering only."""

from datetime import datetime
from uuid import UUID, uuid4

from sqlalchemy import CheckConstraint, DateTime, Index, Integer, String, Uuid, func, text
from sqlalchemy.orm import Mapped, mapped_column

from studio.models.base import Base

_ACTIVE = "status = 'active'"

# Seeded by migration 0006; "Tous niveaux" is the backfill for classes created before it.
ALL_LEVELS_ID = UUID("6f1c2a52-0d0b-4b8e-9a51-2f0a3c1d0002")


class ClassLevel(Base):
    """A level with a required French name and optional English name; retired, never deleted."""

    __tablename__ = "studio_class_levels"
    __table_args__ = (
        CheckConstraint("length(name_fr) BETWEEN 1 AND 60", name="ck_studio_class_levels_name_fr"),
        CheckConstraint(
            "name_en IS NULL OR length(name_en) <= 60", name="ck_studio_class_levels_name_en"
        ),
        CheckConstraint("status in ('active', 'retired')", name="ck_studio_class_levels_status"),
        Index(
            "uq_studio_class_levels_active_name",
            "name_fr",
            unique=True,
            postgresql_where=text(_ACTIVE),
            sqlite_where=text(_ACTIVE),
        ),
    )

    id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid4)
    name_fr: Mapped[str] = mapped_column(String(60), nullable=False)
    name_en: Mapped[str | None] = mapped_column(String(60), nullable=True)
    position: Mapped[int] = mapped_column(Integer, nullable=False)
    status: Mapped[str] = mapped_column(
        String(16), nullable=False, default="active", server_default="active"
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now()
    )
