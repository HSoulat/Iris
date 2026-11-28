"""Studio secondary-language switch (feature 007, T101/T107, FR-021).

Adds ``studio_profiles.secondary_language_enabled`` (boolean, not null, default true);
existing rows read true.

Revision ID: 0012_studio_secondary_language
Revises: 0011_attendance_version
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0012_studio_secondary_language"
down_revision: str | None = "0011_attendance_version"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "studio_profiles",
        sa.Column(
            "secondary_language_enabled",
            sa.Boolean(),
            nullable=False,
            server_default=sa.true(),
        ),
    )


def downgrade() -> None:
    op.drop_column("studio_profiles", "secondary_language_enabled")
