"""Owner "refund anyway" flag on settlement requests (FR-056).

Revision ID: 0007_settlement_policy_override
Revises: 0006_web_experience
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0007_settlement_policy_override"
down_revision: str | None = "0006_web_experience"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    with op.batch_alter_table("studio_settlement_requests") as batch:
        batch.add_column(
            sa.Column("policy_override", sa.Boolean(), nullable=False, server_default=sa.false())
        )


def downgrade() -> None:
    with op.batch_alter_table("studio_settlement_requests") as batch:
        batch.drop_column("policy_override")
