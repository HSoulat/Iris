"""Merge the parallel feature 007 migration branches into one head.

Streams of feature 007 branched from ``0010_admin_list_indexes``: attendance and secondary
language (``0011`` to ``0012``) and content authoring and appearance (``0013`` to ``0014``).
This revision joins them so ``alembic upgrade head`` has a single target. It changes no schema.

Revision ID: 0015_merge_007_streams
Revises: 0012_studio_secondary_language, 0014_appearance_header_footer
"""

from collections.abc import Sequence

revision: str = "0015_merge_007_streams"
down_revision: str | Sequence[str] | None = (
    "0012_studio_secondary_language",
    "0014_appearance_header_footer",
)
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Nothing to change: the merge only joins the two branches."""


def downgrade() -> None:
    """Nothing to change: the merge only joins the two branches."""
