"""Add professor offboarding records.

Revision ID: 0003_teacher_revocations
Revises: 0002_identity_outbox
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0003_teacher_revocations"
down_revision: str | None = "0002_identity_outbox"
branch_labels: Sequence[str] | None = None
depends_on: Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "identity_teacher_revocations",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("teacher_user_id", sa.Uuid(), nullable=False),
        sa.Column("started_by_user_id", sa.Uuid(), nullable=False),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("completed_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(
            ["started_by_user_id"],
            ["identity_users.id"],
        ),
        sa.ForeignKeyConstraint(
            ["teacher_user_id"],
            ["identity_users.id"],
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("teacher_user_id"),
    )


def downgrade() -> None:
    op.drop_table("identity_teacher_revocations")
