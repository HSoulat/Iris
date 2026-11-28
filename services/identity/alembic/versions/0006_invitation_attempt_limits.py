"""Failed invitation attempt counters and invitation locks (feature 001 FR-022).

Revision ID: 0006_invitation_attempt_limits
Revises: 0004_test_signin
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0006_invitation_attempt_limits"
down_revision: str | None = "0004_test_signin"
branch_labels: Sequence[str] | None = None
depends_on: Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "identity_failed_attempts",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("scope", sa.String(32), nullable=False),
        sa.Column("subject", sa.String(80), nullable=False),
        sa.Column("occurred_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index(
        "ix_identity_failed_attempts_lookup",
        "identity_failed_attempts",
        ["scope", "subject", "occurred_at"],
    )
    with op.batch_alter_table("identity_teacher_invitations") as batch:
        batch.add_column(
            sa.Column("failed_attempt_count", sa.Integer(), nullable=False, server_default="0")
        )
        batch.add_column(sa.Column("locked_at", sa.DateTime(timezone=True), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("identity_teacher_invitations") as batch:
        batch.drop_column("locked_at")
        batch.drop_column("failed_attempt_count")
    op.drop_index("ix_identity_failed_attempts_lookup", table_name="identity_failed_attempts")
    op.drop_table("identity_failed_attempts")
