"""Studio appearance (feature 005): appearance states and brand assets, with the Iris draft.

Creates ``studio_brand_assets`` (logo and browser-tab icon images) and ``studio_appearances``
(one row per state: draft, published, previous) and seeds the draft with the original Iris
appearance (feature 005).

Revision ID: 0009_studio_appearance
Revises: 0008_planning_series_locations
"""

from collections.abc import Sequence
from uuid import uuid4

import sqlalchemy as sa
from alembic import op

revision: str = "0009_studio_appearance"
down_revision: str | None = "0008_planning_series_locations"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# Literal copy of apps/client/global.css (migrations are frozen; do not import domain code).
_IRIS_TOKENS = {
    "light": {
        "surface": "#faf7f2",
        "card": "#ffffff",
        "ink": "#1f2a24",
        "muted": "#5b655e",
        "primary": "#3f6b55",
        "on-primary": "#ffffff",
        "accent": "#ad5337",
        "success": "#2f6b3f",
        "warning": "#8a5a00",
        "danger": "#a63a32",
        "divider": "#ddd5c9",
        "input-border": "#8f8576",
        "ring": "#3f6b55",
    },
    "dark": {
        "surface": "#141816",
        "card": "#1e2421",
        "ink": "#ece8e1",
        "muted": "#b0b8b2",
        "primary": "#86baa0",
        "on-primary": "#141816",
        "accent": "#e89678",
        "success": "#7fc48f",
        "warning": "#e0b45c",
        "danger": "#f08a80",
        "divider": "#2e3632",
        "input-border": "#7a847d",
        "ring": "#86baa0",
    },
}
_DEFAULT_MENU = [{"key": key, "visible": True} for key in ("home", "schedule", "teachers", "news")]
_DEFAULT_SECTIONS = [
    {"key": key, "visible": True}
    for key in ("upcoming_classes", "teachers", "news", "practical_info")
]


def upgrade() -> None:
    op.create_table(
        "studio_brand_assets",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("kind", sa.String(8), nullable=False),
        sa.Column("content_type", sa.String(16), nullable=False),
        sa.Column("data", sa.LargeBinary(), nullable=False),
        sa.Column("data_small", sa.LargeBinary(), nullable=True),
        sa.Column("width", sa.Integer(), nullable=False),
        sa.Column("height", sa.Integer(), nullable=False),
        sa.Column("uploaded_by_user_id", sa.Uuid(), nullable=False),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.CheckConstraint("kind in ('logo', 'icon')", name="ck_studio_brand_assets_kind"),
        sa.CheckConstraint(
            "(kind = 'logo' AND content_type = 'image/webp') "
            "OR (kind = 'icon' AND content_type = 'image/png')",
            name="ck_studio_brand_assets_content_type",
        ),
        sa.CheckConstraint("width > 0 AND height > 0", name="ck_studio_brand_assets_dimensions"),
        sa.PrimaryKeyConstraint("id"),
    )
    appearances = op.create_table(
        "studio_appearances",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("state", sa.String(16), nullable=False),
        sa.Column("palette_kind", sa.String(16), nullable=False),
        sa.Column("preset_id", sa.String(32), nullable=True),
        sa.Column("main_color", sa.String(7), nullable=False),
        sa.Column("accent_color", sa.String(7), nullable=False),
        sa.Column("tokens", sa.JSON(), nullable=False),
        sa.Column("contrast_passes", sa.Boolean(), nullable=False),
        sa.Column("menu", sa.JSON(), nullable=False),
        sa.Column("home_sections", sa.JSON(), nullable=False),
        sa.Column("logo_asset_id", sa.Uuid(), nullable=True),
        sa.Column("icon_asset_id", sa.Uuid(), nullable=True),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("updated_by_user_id", sa.Uuid(), nullable=True),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column("published_by_user_id", sa.Uuid(), nullable=True),
        sa.Column("published_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint(
            "state in ('draft', 'published', 'previous')", name="ck_studio_appearances_state"
        ),
        sa.CheckConstraint(
            "palette_kind in ('preset', 'custom')", name="ck_studio_appearances_palette_kind"
        ),
        sa.CheckConstraint(
            "(palette_kind = 'preset' AND preset_id IS NOT NULL) "
            "OR (palette_kind = 'custom' AND preset_id IS NULL)",
            name="ck_studio_appearances_preset",
        ),
        sa.CheckConstraint("version > 0", name="ck_studio_appearances_version"),
        sa.CheckConstraint(
            "state = 'draft' OR (published_at IS NOT NULL AND published_by_user_id IS NOT NULL)",
            name="ck_studio_appearances_published_meta",
        ),
        sa.ForeignKeyConstraint(["logo_asset_id"], ["studio_brand_assets.id"]),
        sa.ForeignKeyConstraint(["icon_asset_id"], ["studio_brand_assets.id"]),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("state", name="uq_studio_appearances_state"),
    )
    op.bulk_insert(
        appearances,
        [
            {
                "id": uuid4(),
                "state": "draft",
                "palette_kind": "preset",
                "preset_id": "iris",
                "main_color": "#3f6b55",
                "accent_color": "#ad5337",
                "tokens": _IRIS_TOKENS,
                "contrast_passes": True,
                "menu": _DEFAULT_MENU,
                "home_sections": _DEFAULT_SECTIONS,
                "logo_asset_id": None,
                "icon_asset_id": None,
                "version": 1,
                "updated_by_user_id": None,
            }
        ],
    )


def downgrade() -> None:
    op.drop_table("studio_appearances")
    op.drop_table("studio_brand_assets")
