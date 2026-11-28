"""The studio's website appearance (feature 005): one draft, one published, one previous row.

Feature 005. Colour formats, JSON shapes, and the
asset ``kind`` of each reference are validated in :mod:`studio.domain.appearance`, because
SQLite has no regular-expression or JSON-schema checks.
"""

from datetime import datetime
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import (
    JSON,
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Integer,
    LargeBinary,
    String,
    UniqueConstraint,
    Uuid,
    func,
)
from sqlalchemy.orm import Mapped, mapped_column

from studio.models.base import Base

APPEARANCE_STATES = ("draft", "published", "previous")


class BrandAsset(Base):
    """An uploaded logo (WebP) or browser-tab icon (PNG, 192 and 32 px); content never changes."""

    __tablename__ = "studio_brand_assets"
    __table_args__ = (
        CheckConstraint("kind in ('logo', 'icon')", name="ck_studio_brand_assets_kind"),
        CheckConstraint(
            "(kind = 'logo' AND content_type = 'image/webp') "
            "OR (kind = 'icon' AND content_type = 'image/png')",
            name="ck_studio_brand_assets_content_type",
        ),
        CheckConstraint("width > 0 AND height > 0", name="ck_studio_brand_assets_dimensions"),
    )

    id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid4)
    kind: Mapped[str] = mapped_column(String(8), nullable=False)
    content_type: Mapped[str] = mapped_column(String(16), nullable=False)
    data: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)
    # Icons only: the 32 × 32 PNG served as the browser-tab icon.
    data_small: Mapped[bytes | None] = mapped_column(LargeBinary, nullable=True)
    width: Mapped[int] = mapped_column(Integer, nullable=False)
    height: Mapped[int] = mapped_column(Integer, nullable=False)
    uploaded_by_user_id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )


class StudioAppearance(Base):
    """Palette, menu, home sections, logo, and icon in one state (draft, published, previous)."""

    __tablename__ = "studio_appearances"
    __table_args__ = (
        CheckConstraint(
            "state in ('draft', 'published', 'previous')", name="ck_studio_appearances_state"
        ),
        CheckConstraint(
            "palette_kind in ('preset', 'custom')", name="ck_studio_appearances_palette_kind"
        ),
        CheckConstraint(
            "(palette_kind = 'preset' AND preset_id IS NOT NULL) "
            "OR (palette_kind = 'custom' AND preset_id IS NULL)",
            name="ck_studio_appearances_preset",
        ),
        CheckConstraint("version > 0", name="ck_studio_appearances_version"),
        CheckConstraint(
            "state = 'draft' OR (published_at IS NOT NULL AND published_by_user_id IS NOT NULL)",
            name="ck_studio_appearances_published_meta",
        ),
        CheckConstraint(
            "color_intensity in ('subtle', 'balanced', 'vivid')",
            name="ck_studio_appearances_color_intensity",
        ),
        CheckConstraint(
            "header_color in ('neutral', 'main', 'accent', 'secondary')",
            name="ck_studio_appearances_header_color",
        ),
        CheckConstraint(
            "footer_color in ('neutral', 'main', 'accent', 'secondary')",
            name="ck_studio_appearances_footer_color",
        ),
        UniqueConstraint("state", name="uq_studio_appearances_state"),
    )

    id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid4)
    state: Mapped[str] = mapped_column(String(16), nullable=False)
    palette_kind: Mapped[str] = mapped_column(String(16), nullable=False)
    preset_id: Mapped[str | None] = mapped_column(String(32), nullable=True)
    main_color: Mapped[str] = mapped_column(String(7), nullable=False)
    accent_color: Mapped[str] = mapped_column(String(7), nullable=False)
    # {"light": {13 tokens}, "dark": {13 tokens}}, derived by the server (research §5).
    tokens: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False)
    contrast_passes: Mapped[bool] = mapped_column(Boolean, nullable=False)
    # 007 shape: [{"kind": "route" | "page" | "external", "id": ..., "visible": bool,
    # "url"?: str, "label"?: {"fr": str, "en": str | None}}]; 0014 converted the 005 `key` shape.
    menu: Mapped[list[dict[str, Any]]] = mapped_column(JSON, nullable=False)
    # Permutation of the six home-section keys (domain HOME_SECTION_KEYS) with visibility.
    home_sections: Mapped[list[dict[str, Any]]] = mapped_column(JSON, nullable=False)
    # Announcement bar and footer (feature 007, FR-082..FR-089); validated shapes in
    # domain/appearance.py. Null = none (no announcement, the locked footer links only).
    announcement: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
    footer: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
    # Colour roles (feature 007, US14, migration 0016); validated in domain/appearance.py.
    secondary_color: Mapped[str | None] = mapped_column(String(7), nullable=True)
    color_intensity: Mapped[str] = mapped_column(
        String(16), nullable=False, default="balanced", server_default="balanced"
    )
    header_color: Mapped[str] = mapped_column(
        String(16), nullable=False, default="neutral", server_default="neutral"
    )
    footer_color: Mapped[str] = mapped_column(
        String(16), nullable=False, default="neutral", server_default="neutral"
    )
    logo_asset_id: Mapped[UUID | None] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("studio_brand_assets.id"), nullable=True
    )
    icon_asset_id: Mapped[UUID | None] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("studio_brand_assets.id"), nullable=True
    )
    # Draft: the If-Match token. Published/previous: the publish counter (public ETag).
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    updated_by_user_id: Mapped[UUID | None] = mapped_column(Uuid(as_uuid=True), nullable=True)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now()
    )
    published_by_user_id: Mapped[UUID | None] = mapped_column(Uuid(as_uuid=True), nullable=True)
    published_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
