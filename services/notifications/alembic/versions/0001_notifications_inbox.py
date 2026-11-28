"""Add the durable, idempotent notifications event inbox.

Revision ID: 0001_notifications_inbox
Revises: 0000_notifications_base
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0001_notifications_inbox"
down_revision: str | None = "0000_notifications_base"
branch_labels: Sequence[str] | None = None
depends_on: Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "notifications_inbox_events",
        sa.Column("event_id", sa.Uuid(), nullable=False),
        sa.Column("event_type", sa.String(length=120), nullable=False),
        sa.Column("aggregate_type", sa.String(length=80), nullable=False),
        sa.Column("aggregate_id", sa.Uuid(), nullable=False),
        sa.Column("aggregate_version", sa.Integer(), nullable=False),
        sa.Column("occurred_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("data", sa.JSON(), nullable=False),
        sa.Column(
            "received_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column("processed_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint(
            "aggregate_version > 0", name="ck_notifications_inbox_aggregate_version"
        ),
        sa.PrimaryKeyConstraint("event_id"),
    )
    op.create_index(
        "ix_notifications_inbox_processed_at",
        "notifications_inbox_events",
        ["processed_at"],
    )


def downgrade() -> None:
    op.drop_index("ix_notifications_inbox_processed_at", table_name="notifications_inbox_events")
    op.drop_table("notifications_inbox_events")
