"""Add published catalog and individual class sessions.

Revision ID: 0003_public_catalog
Revises: 0002_studio_outbox
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0003_public_catalog"
down_revision: str | None = "0002_studio_outbox"
branch_labels: Sequence[str] | None = None
depends_on: Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "studio_content_pages",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("slug", sa.String(length=120), nullable=False),
        sa.Column("title", sa.String(length=200), nullable=False),
        sa.Column("body", sa.Text(), nullable=False),
        sa.Column("navigation_label", sa.String(length=120), nullable=True),
        sa.Column("navigation_position", sa.Integer(), nullable=False),
        sa.Column("status", sa.String(length=16), nullable=False),
        sa.Column("created_by_user_id", sa.Uuid(), nullable=False),
        sa.Column("updated_by_user_id", sa.Uuid(), nullable=False),
        sa.Column("published_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.CheckConstraint(
            "status in ('draft', 'published', 'archived')",
            name="ck_studio_content_pages_status",
        ),
        sa.CheckConstraint("version > 0", name="ck_studio_content_pages_version"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("slug"),
    )
    op.create_index(
        "ix_studio_content_pages_public_order",
        "studio_content_pages",
        ["status", "navigation_position", "slug", "id"],
    )
    op.create_table(
        "studio_news_posts",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("title", sa.String(length=200), nullable=False),
        sa.Column("body", sa.Text(), nullable=False),
        sa.Column("status", sa.String(length=16), nullable=False),
        sa.Column("author_user_id", sa.Uuid(), nullable=False),
        sa.Column("published_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.CheckConstraint(
            "status in ('draft', 'published', 'archived')",
            name="ck_studio_news_posts_status",
        ),
        sa.CheckConstraint("version > 0", name="ck_studio_news_posts_version"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "ix_studio_news_posts_public_order",
        "studio_news_posts",
        ["status", "published_at", "id"],
    )
    op.create_table(
        "studio_class_sessions",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("teacher_user_id", sa.Uuid(), nullable=False),
        sa.Column("title", sa.String(length=200), nullable=False),
        sa.Column("description", sa.Text(), nullable=False),
        sa.Column("starts_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("ends_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("studio_timezone", sa.String(length=64), nullable=False),
        sa.Column("location", sa.String(length=200), nullable=False),
        sa.Column("capacity", sa.Integer(), nullable=False),
        sa.Column("status", sa.String(length=16), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("created_by_user_id", sa.Uuid(), nullable=False),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.CheckConstraint("ends_at > starts_at", name="ck_studio_class_sessions_time_range"),
        sa.CheckConstraint("capacity > 0", name="ck_studio_class_sessions_capacity"),
        sa.CheckConstraint(
            "status in ('scheduled', 'cancelled', 'completed', 'archived')",
            name="ck_studio_class_sessions_status",
        ),
        sa.CheckConstraint("version > 0", name="ck_studio_class_sessions_version"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "ix_studio_class_sessions_public_schedule",
        "studio_class_sessions",
        ["status", "starts_at", "id"],
    )


def downgrade() -> None:
    op.drop_index("ix_studio_class_sessions_public_schedule", table_name="studio_class_sessions")
    op.drop_table("studio_class_sessions")
    op.drop_index("ix_studio_news_posts_public_order", table_name="studio_news_posts")
    op.drop_table("studio_news_posts")
    op.drop_index("ix_studio_content_pages_public_order", table_name="studio_content_pages")
    op.drop_table("studio_content_pages")
