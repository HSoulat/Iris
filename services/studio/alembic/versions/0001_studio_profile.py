"""Create the singleton studio profile.

Revision ID: 0001_studio_profile
Revises: 0000_studio_base
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0001_studio_profile"
down_revision: str | None = "0000_studio_base"
branch_labels: Sequence[str] | None = None
depends_on: Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "studio_profiles",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("singleton_key", sa.SmallInteger(), server_default="1", nullable=False),
        sa.Column("name", sa.String(length=160), nullable=False),
        sa.Column("description", sa.Text(), nullable=False),
        sa.Column("timezone", sa.String(length=64), nullable=False),
        sa.Column("default_language", sa.String(length=32), nullable=False),
        sa.Column("currency", sa.String(length=3), nullable=False),
        sa.Column("location", sa.JSON(), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.CheckConstraint("singleton_key = 1", name="ck_studio_profiles_singleton"),
        sa.CheckConstraint(
            "currency = upper(currency) AND length(currency) = 3",
            name="ck_studio_profiles_currency",
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("singleton_key", name="uq_studio_profiles_singleton"),
    )


def downgrade() -> None:
    op.drop_table("studio_profiles")
