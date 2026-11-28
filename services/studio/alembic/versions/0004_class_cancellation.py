"""Add class change proposals, attendance records, and class cancellation workflows.

Revision ID: 0004_class_cancellation
Revises: 0005_waitlist
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# Revision IDs follow the task plan's file names; the chain order is 0003 -> 0005 -> 0004.
revision: str = "0004_class_cancellation"
down_revision: str | None = "0005_waitlist"
branch_labels: Sequence[str] | None = None
depends_on: Sequence[str] | None = None


def _timestamps(created_default: bool = True) -> list[sa.Column]:
    columns = [
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        )
    ]
    if created_default:
        columns.insert(
            0,
            sa.Column(
                "created_at",
                sa.DateTime(timezone=True),
                server_default=sa.func.now(),
                nullable=False,
            ),
        )
    return columns


def upgrade() -> None:
    op.create_table(
        "studio_class_change_proposals",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("class_session_id", sa.Uuid(), nullable=False),
        sa.Column("changes", sa.JSON(), nullable=False),
        sa.Column("base_version", sa.Integer(), nullable=False),
        sa.Column("affected_booking_count", sa.Integer(), nullable=False),
        sa.Column("status", sa.String(length=24), nullable=False),
        sa.Column("proposed_by_user_id", sa.Uuid(), nullable=False),
        sa.Column("confirmed_by_user_id", sa.Uuid(), nullable=True),
        *_timestamps(),
        sa.CheckConstraint(
            "status in ('pending_confirmation', 'confirmed', 'rejected')",
            name="ck_studio_change_proposals_status",
        ),
        sa.ForeignKeyConstraint(["class_session_id"], ["studio_class_sessions.id"]),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "ix_studio_change_proposals_class",
        "studio_class_change_proposals",
        ["class_session_id", "status"],
    )
    op.create_table(
        "studio_attendance_records",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("booking_id", sa.Uuid(), nullable=False),
        sa.Column("recorded_by_user_id", sa.Uuid(), nullable=False),
        sa.Column("status", sa.String(length=16), nullable=False),
        sa.Column("recorded_at", sa.DateTime(timezone=True), nullable=False),
        *_timestamps(created_default=False),
        sa.CheckConstraint(
            "status in ('attended', 'absent')", name="ck_studio_attendance_records_status"
        ),
        sa.ForeignKeyConstraint(["booking_id"], ["studio_bookings.id"]),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("booking_id"),
    )
    op.create_table(
        "studio_class_cancellations",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("class_session_id", sa.Uuid(), nullable=False),
        sa.Column("initiated_by_user_id", sa.Uuid(), nullable=False),
        sa.Column("reason", sa.String(length=500), nullable=False),
        sa.Column("status", sa.String(length=16), nullable=False),
        sa.Column("affected_booking_count", sa.Integer(), nullable=False),
        sa.Column("refund_count", sa.Integer(), nullable=False),
        sa.Column("pass_restoration_count", sa.Integer(), nullable=False),
        sa.Column("idempotency_key", sa.String(length=128), nullable=False),
        sa.Column("last_error", sa.String(length=64), nullable=True),
        *_timestamps(),
        sa.CheckConstraint(
            "status in ('processing', 'completed', 'failed')",
            name="ck_studio_class_cancellations_status",
        ),
        sa.ForeignKeyConstraint(["class_session_id"], ["studio_class_sessions.id"]),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("class_session_id"),
    )


def downgrade() -> None:
    op.drop_table("studio_class_cancellations")
    op.drop_table("studio_attendance_records")
    op.drop_index("ix_studio_change_proposals_class", table_name="studio_class_change_proposals")
    op.drop_table("studio_class_change_proposals")
