"""Account deletion orchestration state (FR-060, FR-061, research §16)."""

from datetime import datetime
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import JSON, CheckConstraint, DateTime, Index, String, Uuid, text
from sqlalchemy.orm import Mapped, mapped_column

from identity.models.base import Base

DELETION_STEPS = ("commerce", "studio", "notifications")
_OPEN = "status = 'in_progress'"


def initial_steps() -> dict[str, dict[str, Any]]:
    """Every service step pending, in execution order (commerce snapshot first)."""
    return {
        step: {"status": "pending", "attempts": 0, "last_error_code": None}
        for step in DELETION_STEPS
    }


class AccountDeletionRequest(Base):
    """One student's deletion; `stalled_at` is set when a step exhausts its retries."""

    __tablename__ = "identity_account_deletion_requests"
    __table_args__ = (
        CheckConstraint(
            "status in ('in_progress', 'completed')",
            name="ck_identity_account_deletion_requests_status",
        ),
        CheckConstraint(
            "status <> 'completed' OR completed_at IS NOT NULL",
            name="ck_identity_account_deletion_requests_completed",
        ),
        Index(
            "uq_identity_account_deletion_requests_open",
            "user_id",
            unique=True,
            postgresql_where=text(_OPEN),
            sqlite_where=text(_OPEN),
        ),
        Index("ix_identity_account_deletion_requests_stalled", "status", "stalled_at"),
    )

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True, default=uuid4)
    # The user row is removed on completion; the ID stays only to identify the request.
    user_id: Mapped[UUID] = mapped_column(Uuid, nullable=False)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="in_progress")
    steps: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=initial_steps)
    requested_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    stalled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
