"""Weekly class series and their reviewed "this and following classes" changes (feature 004).

A series stores only its repetition rule; every class of the series stays a full
:class:`~studio.models.class_session.ClassSession` linked by ``series_id`` and
``series_position`` (feature 004).
"""

from datetime import datetime, time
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
    Time,
    UniqueConstraint,
    Uuid,
    func,
)
from sqlalchemy.orm import Mapped, mapped_column

from studio.models.base import Base


class ClassSeries(Base):
    """A weekly rule in the studio time zone: same weekday, wall-clock start, and duration."""

    __tablename__ = "studio_class_series"
    __table_args__ = (
        CheckConstraint("weekday BETWEEN 1 AND 7", name="ck_studio_class_series_weekday"),
        CheckConstraint(
            "duration_minutes BETWEEN 5 AND 720", name="ck_studio_class_series_duration"
        ),
        CheckConstraint("class_count BETWEEN 1 AND 52", name="ck_studio_class_series_count"),
        UniqueConstraint(
            "created_by_user_id", "idempotency_key", name="uq_studio_class_series_idempotency"
        ),
    )

    id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid4)
    # ISO weekday in the studio time zone: 1 = Monday … 7 = Sunday.
    weekday: Mapped[int] = mapped_column(Integer, nullable=False)
    local_start_time: Mapped[time] = mapped_column(Time(), nullable=False)
    duration_minutes: Mapped[int] = mapped_column(Integer, nullable=False)
    timezone: Mapped[str] = mapped_column(String(64), nullable=False)
    # 2–52 when created; a split ("this and following" rule change) may leave fewer.
    class_count: Mapped[int] = mapped_column(Integer, nullable=False)
    created_by_user_id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), nullable=False)
    idempotency_key: Mapped[str] = mapped_column(String(128), nullable=False)
    split_from_series_id: Mapped[UUID | None] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("studio_class_series.id", name="fk_studio_class_series_split_from"),
        nullable=True,
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now()
    )


class SeriesChangeProposal(Base):
    """A reviewed change or cancellation of a series from one class onwards.

    ``items`` snapshots every class in scope with the version it had when proposed;
    confirmation applies all of them atomically or none (``series.changed_since_proposal``).
    """

    __tablename__ = "studio_series_change_proposals"
    __table_args__ = (
        CheckConstraint("kind in ('change', 'cancel')", name="ck_studio_series_proposals_kind"),
        CheckConstraint(
            "status in ('pending_confirmation', 'confirmed', 'rejected')",
            name="ck_studio_series_proposals_status",
        ),
        Index("ix_studio_series_proposals_series", "series_id", "status"),
    )

    id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid4)
    series_id: Mapped[UUID] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("studio_class_series.id", name="fk_studio_series_proposals_series"),
        nullable=False,
    )
    from_class_id: Mapped[UUID] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("studio_class_sessions.id", name="fk_studio_series_proposals_from_class"),
        nullable=False,
    )
    kind: Mapped[str] = mapped_column(String(16), nullable=False)
    changes: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False)
    items: Mapped[list[dict[str, Any]]] = mapped_column(JSON, nullable=False)
    status: Mapped[str] = mapped_column(String(24), nullable=False, default="pending_confirmation")
    proposed_by_user_id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), nullable=False)
    confirmed_by_user_id: Mapped[UUID | None] = mapped_column(Uuid(as_uuid=True), nullable=True)
    idempotency_key: Mapped[str | None] = mapped_column(String(128), nullable=True)
    # Set when a confirmed rule change split the series (the new series' ID).
    new_series_id: Mapped[UUID | None] = mapped_column(Uuid(as_uuid=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now()
    )
