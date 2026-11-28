"""Individually scheduled studio classes exposed by the public catalog."""

from datetime import datetime
from uuid import UUID, uuid4

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    Uuid,
    func,
)
from sqlalchemy.orm import Mapped, mapped_column

from studio.models.base import Base
from studio.models.class_level import ALL_LEVELS_ID


class ClassSession(Base):
    """One scheduled class; booking counts are added by the booking domain."""

    __tablename__ = "studio_class_sessions"
    __table_args__ = (
        CheckConstraint("ends_at > starts_at", name="ck_studio_class_sessions_time_range"),
        CheckConstraint("capacity > 0", name="ck_studio_class_sessions_capacity"),
        CheckConstraint(
            "status in ('scheduled', 'cancelled', 'completed', 'archived')",
            name="ck_studio_class_sessions_status",
        ),
        CheckConstraint("version > 0", name="ck_studio_class_sessions_version"),
        CheckConstraint("price_minor >= 0", name="ck_studio_class_sessions_price"),
        Index("ix_studio_class_sessions_public_schedule", "status", "starts_at", "id"),
        Index("ix_studio_class_sessions_level", "level_id", "starts_at"),
        # Conflict checks (feature 004): overlaps by teacher or by location.
        Index("ix_studio_class_sessions_teacher_time", "teacher_user_id", "starts_at"),
        Index("ix_studio_class_sessions_location_time", "location_id", "starts_at"),
        UniqueConstraint(
            "series_id", "series_position", name="uq_studio_class_sessions_series_position"
        ),
        CheckConstraint(
            "series_id IS NULL OR series_position IS NOT NULL",
            name="ck_studio_class_sessions_series_position",
        ),
    )

    id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid4)
    teacher_user_id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), nullable=False)
    title: Mapped[str] = mapped_column(String(200), nullable=False)
    title_en: Mapped[str | None] = mapped_column(String(200), nullable=True)
    description: Mapped[str] = mapped_column(Text, nullable=False, default="")
    description_en: Mapped[str | None] = mapped_column(Text, nullable=True)
    level_id: Mapped[UUID] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("studio_class_levels.id", name="fk_studio_class_sessions_level"),
        nullable=False,
        default=lambda: ALL_LEVELS_ID,
    )
    starts_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    ends_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    studio_timezone: Mapped[str] = mapped_column(String(64), nullable=False)
    # Feature 004: a location from the studio's list (FR-029); null means no location.
    location_id: Mapped[UUID | None] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("studio_locations.id", name="fk_studio_class_sessions_location"),
        nullable=True,
    )
    capacity: Mapped[int] = mapped_column(Integer, nullable=False)
    price_minor: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="scheduled")
    # Feature 004 weekly series: position 1…N; ``series_customized`` marks a class changed
    # on its own ("this class only"), which a later series change will overwrite.
    series_id: Mapped[UUID | None] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("studio_class_series.id", name="fk_studio_class_sessions_series"),
        nullable=True,
    )
    series_position: Mapped[int | None] = mapped_column(Integer, nullable=True)
    series_customized: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default="0"
    )
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    # Bumped once per attendance save that changes a booking; served as the roster ETag.
    attendance_version: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default="0"
    )
    created_by_user_id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now()
    )
