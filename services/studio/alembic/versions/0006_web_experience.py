"""Feature 002: presentation, teacher profiles, media, class levels, English content, waitlist
ranking, and owner support-action records.

Revision ID: 0006_web_experience
Revises: 0004_class_cancellation
"""

from collections.abc import Sequence
from uuid import UUID

import sqlalchemy as sa
from alembic import op

# The studio chain is 0003 -> 0005 -> 0004 (see 0004), so this follows 0004, the head.
revision: str = "0006_web_experience"
down_revision: str | None = "0004_class_cancellation"
branch_labels: Sequence[str] | None = None
depends_on: Sequence[str] | None = None

# Stable IDs for the seeded levels (data-model ClassLevel) so environments agree.
LEVELS: tuple[tuple[UUID, str, str, int], ...] = (
    (UUID("6f1c2a52-0d0b-4b8e-9a51-2f0a3c1d0001"), "Débutant", "Beginner", 1),
    (UUID("6f1c2a52-0d0b-4b8e-9a51-2f0a3c1d0002"), "Tous niveaux", "All levels", 2),
    (UUID("6f1c2a52-0d0b-4b8e-9a51-2f0a3c1d0003"), "Intermédiaire", "Intermediate", 3),
    (UUID("6f1c2a52-0d0b-4b8e-9a51-2f0a3c1d0004"), "Avancé", "Advanced", 4),
)
ALL_LEVELS_ID = LEVELS[1][0]

_ACTIVE_LEVEL = "status = 'active'"


def _now() -> sa.Column:
    return sa.Column(
        "updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
    )


def upgrade() -> None:
    op.create_table(
        "studio_media_assets",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("alt_text", sa.String(length=250), nullable=True),
        sa.Column("alt_text_en", sa.String(length=250), nullable=True),
        sa.Column("content_type", sa.String(length=32), nullable=False),
        sa.Column("variant_480", sa.LargeBinary(), nullable=False),
        sa.Column("variant_960", sa.LargeBinary(), nullable=False),
        sa.Column("variant_1600", sa.LargeBinary(), nullable=False),
        sa.Column("width", sa.Integer(), nullable=False),
        sa.Column("height", sa.Integer(), nullable=False),
        sa.Column("uploaded_by_user_id", sa.Uuid(), nullable=False),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.CheckConstraint(
            "content_type = 'image/webp'", name="ck_studio_media_assets_content_type"
        ),
        sa.CheckConstraint(
            "alt_text IS NULL OR length(alt_text) BETWEEN 1 AND 250",
            name="ck_studio_media_assets_alt_text",
        ),
        sa.CheckConstraint("width > 0 AND height > 0", name="ck_studio_media_assets_dimensions"),
        sa.PrimaryKeyConstraint("id"),
    )

    op.create_table(
        "studio_presentations",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("state", sa.String(length=16), nullable=False),
        sa.Column("tagline", sa.String(length=140), nullable=False),
        sa.Column("tagline_en", sa.String(length=140), nullable=True),
        sa.Column("introduction", sa.Text(), nullable=False),
        sa.Column("introduction_en", sa.Text(), nullable=True),
        sa.Column("hero_media_id", sa.Uuid(), nullable=True),
        sa.Column("practical_info", sa.JSON(), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("updated_by_user_id", sa.Uuid(), nullable=False),
        _now(),
        sa.CheckConstraint("state in ('draft', 'published')", name="ck_studio_presentations_state"),
        sa.CheckConstraint(
            "length(tagline) BETWEEN 1 AND 140", name="ck_studio_presentations_tagline"
        ),
        sa.CheckConstraint(
            "length(introduction) BETWEEN 1 AND 2000",
            name="ck_studio_presentations_introduction",
        ),
        sa.CheckConstraint(
            "introduction_en IS NULL OR length(introduction_en) <= 2000",
            name="ck_studio_presentations_introduction_en",
        ),
        sa.CheckConstraint("version > 0", name="ck_studio_presentations_version"),
        sa.ForeignKeyConstraint(["hero_media_id"], ["studio_media_assets.id"]),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("state", name="uq_studio_presentations_state"),
    )

    op.create_table(
        "studio_teacher_profiles",
        sa.Column("teacher_user_id", sa.Uuid(), nullable=False),
        sa.Column("bio", sa.String(length=600), nullable=False, server_default=""),
        sa.Column("bio_en", sa.String(length=600), nullable=True),
        sa.Column("photo_media_id", sa.Uuid(), nullable=True),
        sa.Column("published", sa.Boolean(), nullable=False, server_default=sa.false()),
        _now(),
        sa.CheckConstraint("length(bio) <= 600", name="ck_studio_teacher_profiles_bio"),
        sa.CheckConstraint(
            "bio_en IS NULL OR length(bio_en) <= 600", name="ck_studio_teacher_profiles_bio_en"
        ),
        sa.ForeignKeyConstraint(["photo_media_id"], ["studio_media_assets.id"]),
        sa.PrimaryKeyConstraint("teacher_user_id"),
    )

    levels = op.create_table(
        "studio_class_levels",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("name_fr", sa.String(length=60), nullable=False),
        sa.Column("name_en", sa.String(length=60), nullable=True),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.Column("status", sa.String(length=16), nullable=False, server_default="active"),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        _now(),
        sa.CheckConstraint(
            "length(name_fr) BETWEEN 1 AND 60", name="ck_studio_class_levels_name_fr"
        ),
        sa.CheckConstraint(
            "name_en IS NULL OR length(name_en) <= 60", name="ck_studio_class_levels_name_en"
        ),
        sa.CheckConstraint("status in ('active', 'retired')", name="ck_studio_class_levels_status"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "uq_studio_class_levels_active_name",
        "studio_class_levels",
        ["name_fr"],
        unique=True,
        postgresql_where=sa.text(_ACTIVE_LEVEL),
        sqlite_where=sa.text(_ACTIVE_LEVEL),
    )
    op.bulk_insert(
        levels,
        [
            {"id": level_id, "name_fr": fr, "name_en": en, "position": position, "status": "active"}
            for level_id, fr, en, position in LEVELS
        ],
    )

    with op.batch_alter_table("studio_class_sessions") as batch:
        batch.add_column(sa.Column("level_id", sa.Uuid(), nullable=True))
        batch.add_column(sa.Column("title_en", sa.String(length=200), nullable=True))
        batch.add_column(sa.Column("description_en", sa.Text(), nullable=True))
    op.execute(
        sa.text("UPDATE studio_class_sessions SET level_id = :level").bindparams(
            sa.bindparam("level", ALL_LEVELS_ID, type_=sa.Uuid())
        )
    )
    with op.batch_alter_table("studio_class_sessions") as batch:
        batch.alter_column("level_id", existing_type=sa.Uuid(), nullable=False)
        batch.create_foreign_key(
            "fk_studio_class_sessions_level", "studio_class_levels", ["level_id"], ["id"]
        )
        batch.create_index("ix_studio_class_sessions_level", ["level_id", "starts_at"])

    with op.batch_alter_table("studio_content_pages") as batch:
        batch.add_column(sa.Column("title_en", sa.String(length=200), nullable=True))
        batch.add_column(sa.Column("body_en", sa.Text(), nullable=True))
        batch.add_column(sa.Column("navigation_label_en", sa.String(length=120), nullable=True))
    with op.batch_alter_table("studio_news_posts") as batch:
        batch.add_column(sa.Column("title_en", sa.String(length=200), nullable=True))
        batch.add_column(sa.Column("body_en", sa.Text(), nullable=True))

    with op.batch_alter_table("studio_profiles") as batch:
        batch.alter_column(
            "default_language", existing_type=sa.String(length=32), server_default="fr"
        )
    op.execute("UPDATE studio_profiles SET default_language = 'fr'")

    # Owner-ordered waitlists (FR-057): rank starts at each entry's position in created_at order.
    with op.batch_alter_table("studio_waitlist_entries") as batch:
        batch.add_column(sa.Column("rank", sa.Numeric(24, 12), nullable=True))
        batch.add_column(
            sa.Column("offered_by_owner", sa.Boolean(), nullable=False, server_default=sa.false())
        )
    op.execute(
        "UPDATE studio_waitlist_entries SET rank = ("
        " SELECT COUNT(*) FROM studio_waitlist_entries AS earlier"
        " WHERE earlier.class_session_id = studio_waitlist_entries.class_session_id"
        " AND (earlier.created_at < studio_waitlist_entries.created_at"
        " OR (earlier.created_at = studio_waitlist_entries.created_at"
        " AND earlier.id <= studio_waitlist_entries.id)))"
    )
    with op.batch_alter_table("studio_waitlist_entries") as batch:
        batch.alter_column("rank", existing_type=sa.Numeric(24, 12), nullable=False)
        batch.create_index("ix_studio_waitlist_queue", ["class_session_id", "rank", "created_at"])

    op.create_table(
        "studio_support_action_records",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("kind", sa.String(length=32), nullable=False),
        sa.Column("target_id", sa.Uuid(), nullable=False),
        sa.Column("reason", sa.String(length=500), nullable=False),
        sa.Column("refund_override", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("actor_user_id", sa.Uuid(), nullable=False),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.CheckConstraint(
            "kind in ('booking_cancelled', 'waitlist_moved', 'waitlist_offered')",
            name="ck_studio_support_action_records_kind",
        ),
        sa.CheckConstraint(
            "length(reason) BETWEEN 1 AND 500", name="ck_studio_support_action_records_reason"
        ),
        sa.CheckConstraint(
            "NOT refund_override OR kind = 'booking_cancelled'",
            name="ck_studio_support_action_records_override",
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "ix_studio_support_action_records_target",
        "studio_support_action_records",
        ["target_id", "created_at"],
    )


def downgrade() -> None:
    op.drop_index(
        "ix_studio_support_action_records_target", table_name="studio_support_action_records"
    )
    op.drop_table("studio_support_action_records")

    with op.batch_alter_table("studio_waitlist_entries") as batch:
        batch.drop_index("ix_studio_waitlist_queue")
        batch.drop_column("offered_by_owner")
        batch.drop_column("rank")

    with op.batch_alter_table("studio_profiles") as batch:
        batch.alter_column(
            "default_language", existing_type=sa.String(length=32), server_default=None
        )

    with op.batch_alter_table("studio_news_posts") as batch:
        batch.drop_column("body_en")
        batch.drop_column("title_en")
    with op.batch_alter_table("studio_content_pages") as batch:
        batch.drop_column("navigation_label_en")
        batch.drop_column("body_en")
        batch.drop_column("title_en")

    with op.batch_alter_table("studio_class_sessions") as batch:
        batch.drop_index("ix_studio_class_sessions_level")
        batch.drop_constraint("fk_studio_class_sessions_level", type_="foreignkey")
        batch.drop_column("description_en")
        batch.drop_column("title_en")
        batch.drop_column("level_id")

    op.drop_index("uq_studio_class_levels_active_name", table_name="studio_class_levels")
    op.drop_table("studio_class_levels")
    op.drop_table("studio_teacher_profiles")
    op.drop_table("studio_presentations")
    op.drop_table("studio_media_assets")
