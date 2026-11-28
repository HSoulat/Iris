"""Indexes behind admin list search, filters and cursor pages (feature 002, T110, FR-028).

Adds ``lower(title)`` indexes for prefix search on classes, pages and news, the admin
content orderings, and the roster order of a class's bookings. Indexes only; no data change.

Revision ID: 0010_admin_list_indexes
Revises: 0009_studio_appearance
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0010_admin_list_indexes"
down_revision: str | None = "0009_studio_appearance"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_INDEXES = (
    ("ix_studio_class_sessions_title_lower", "studio_class_sessions", [sa.text("lower(title)")]),
    ("ix_studio_content_pages_title_lower", "studio_content_pages", [sa.text("lower(title)")]),
    ("ix_studio_news_posts_title_lower", "studio_news_posts", [sa.text("lower(title)")]),
    (
        "ix_studio_content_pages_admin_order",
        "studio_content_pages",
        ["navigation_position", "slug", "id"],
    ),
    ("ix_studio_news_posts_admin_order", "studio_news_posts", ["created_at", "id"]),
    (
        "ix_studio_bookings_roster_order",
        "studio_bookings",
        ["class_session_id", "created_at", "id"],
    ),
)


def upgrade() -> None:
    for name, table, columns in _INDEXES:
        op.create_index(name, table, columns)


def downgrade() -> None:
    for name, table, _ in reversed(_INDEXES):
        op.drop_index(name, table_name=table)
