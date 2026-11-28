"""Content authoring and media references (feature 007, T085, US6 and US13).

Adds ``author_access_ended_at`` to pages and news, ``studio_news_posts.updated_by_user_id``
(backfilled from ``author_user_id``), ``studio_teacher_profiles.version`` (backfilled to 1) and
``updated_by_user_id`` (nullable),
``studio_media_assets.size_bytes`` (total of the three stored variants, backfilled from the
blob lengths), ``studio_presentations.home_title``/``home_title_en``, and the
``studio_media_references`` table with a backfill from the ``data-media-id`` values in
existing bodies. Not-null columns are added with a default and no table rebuild, because a
SQLite batch rebuild cannot copy the ``lower(title)`` expression indexes from 0010.

Revision ID: 0013_content_media_refs
Revises: 0010_admin_list_indexes
"""

import re
from collections.abc import Sequence
from uuid import UUID

import sqlalchemy as sa
from alembic import op

revision: str = "0013_content_media_refs"
down_revision: str | None = "0010_admin_list_indexes"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_MEDIA_ID = re.compile(r"""data-media-id\s*=\s*["']([0-9a-fA-F-]{32,36})["']""")
_NIL_UUID = "00000000-0000-0000-0000-000000000000"


def _ids(*texts: str | None) -> set[UUID]:
    found: set[UUID] = set()
    for text in texts:
        for match in _MEDIA_ID.findall(text or ""):
            try:
                found.add(UUID(match))
            except ValueError:
                continue
    return found


def upgrade() -> None:
    connection = op.get_bind()
    postgres = connection.dialect.name == "postgresql"

    op.add_column(
        "studio_content_pages",
        sa.Column("author_access_ended_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.add_column(
        "studio_news_posts",
        sa.Column("author_access_ended_at", sa.DateTime(timezone=True), nullable=True),
    )
    nil = _NIL_UUID if postgres else _NIL_UUID.replace("-", "")
    op.add_column(
        "studio_news_posts",
        sa.Column("updated_by_user_id", sa.Uuid(), nullable=False, server_default=nil),
    )
    op.execute("UPDATE studio_news_posts SET updated_by_user_id = author_user_id")
    if postgres:
        op.alter_column("studio_news_posts", "updated_by_user_id", server_default=None)
    op.add_column(
        "studio_teacher_profiles",
        sa.Column("version", sa.Integer(), nullable=False, server_default="1"),
    )
    op.add_column(
        "studio_teacher_profiles", sa.Column("updated_by_user_id", sa.Uuid(), nullable=True)
    )
    op.add_column("studio_presentations", sa.Column("home_title", sa.Text(), nullable=True))
    op.add_column("studio_presentations", sa.Column("home_title_en", sa.Text(), nullable=True))
    op.add_column(
        "studio_media_assets",
        sa.Column("size_bytes", sa.Integer(), nullable=False, server_default="0"),
    )
    op.execute(
        "UPDATE studio_media_assets SET size_bytes ="
        " length(variant_480) + length(variant_960) + length(variant_1600)"
    )

    references = op.create_table(
        "studio_media_references",
        sa.Column(
            "media_id",
            sa.Uuid(),
            sa.ForeignKey(
                "studio_media_assets.id",
                ondelete="RESTRICT",
                name="fk_studio_media_references_media_id",
            ),
            nullable=False,
        ),
        sa.Column("item_kind", sa.String(24), nullable=False),
        sa.Column("item_id", sa.Uuid(), nullable=False),
        sa.Column("item_state", sa.String(16), nullable=False),
        sa.PrimaryKeyConstraint(
            "media_id", "item_kind", "item_id", "item_state", name="pk_studio_media_references"
        ),
        sa.CheckConstraint(
            "item_kind in ('page', 'news', 'presentation', 'appearance_footer', 'teacher_bio')",
            name="ck_studio_media_references_item_kind",
        ),
        sa.CheckConstraint(
            "item_state in ('draft', 'published', 'previous')",
            name="ck_studio_media_references_item_state",
        ),
    )
    op.create_index("ix_studio_media_references_media_id", "studio_media_references", ["media_id"])

    media = sa.table("studio_media_assets", sa.column("id", sa.Uuid()))
    existing = {row[0] for row in connection.execute(sa.select(media.c.id))}
    sources = (
        ("page", "studio_content_pages", ("body", "body_en"), None),
        ("news", "studio_news_posts", ("body", "body_en"), None),
        ("presentation", "studio_presentations", ("introduction", "introduction_en"), "state"),
        ("teacher_bio", "studio_teacher_profiles", ("bio", "bio_en"), None),
    )
    rows: set[tuple[UUID, str, UUID, str]] = set()
    for kind, table_name, fields, state_column in sources:
        key = "teacher_user_id" if kind == "teacher_bio" else "id"
        columns = [sa.column(key, sa.Uuid()), *(sa.column(f, sa.Text()) for f in fields)]
        if state_column:
            columns.append(sa.column(state_column, sa.String()))
        table = sa.table(table_name, *columns)
        for row in connection.execute(sa.select(table)).all():
            state = row[-1] if state_column else "published"
            for media_id in _ids(*row[1 : 1 + len(fields)]) & existing:
                rows.add((media_id, kind, row[0], state))
    if rows:
        op.bulk_insert(
            references,
            [
                {"media_id": m, "item_kind": k, "item_id": i, "item_state": s}
                for m, k, i, s in sorted(rows, key=str)
            ],
        )


def downgrade() -> None:
    # Plain DROP COLUMN (SQLite >= 3.35): batch mode would rebuild the tables and cannot copy
    # the ``lower(title)`` expression indexes from 0010.
    op.drop_index("ix_studio_media_references_media_id", table_name="studio_media_references")
    op.drop_table("studio_media_references")
    op.drop_column("studio_media_assets", "size_bytes")
    op.drop_column("studio_presentations", "home_title_en")
    op.drop_column("studio_presentations", "home_title")
    op.drop_column("studio_teacher_profiles", "updated_by_user_id")
    op.drop_column("studio_teacher_profiles", "version")
    op.drop_column("studio_news_posts", "updated_by_user_id")
    op.drop_column("studio_news_posts", "author_access_ended_at")
    op.drop_column("studio_content_pages", "author_access_ended_at")
