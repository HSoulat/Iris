"""Class attendance version for optimistic concurrency (feature 007, T022/T025, FR-016b).

Adds ``studio_class_sessions.attendance_version`` (integer, not null, default 0); existing
rows read 0. Separate from the class ``version``.

Revision ID: 0011_attendance_version
Revises: 0010_admin_list_indexes
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0011_attendance_version"
down_revision: str | None = "0010_admin_list_indexes"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "studio_class_sessions",
        sa.Column("attendance_version", sa.Integer(), nullable=False, server_default="0"),
    )


def downgrade() -> None:
    # Plain DROP COLUMN (SQLite >= 3.35): batch mode would rebuild the table and cannot copy
    # the ``lower(title)`` expression index from 0010.
    op.drop_column("studio_class_sessions", "attendance_version")
