"""Studio images stored as re-encoded WebP variants in the studio database (research §3)."""

from datetime import datetime
from uuid import UUID, uuid4

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    LargeBinary,
    String,
    Uuid,
    func,
)
from sqlalchemy.engine.interfaces import ExecutionContext
from sqlalchemy.orm import Mapped, mapped_column

from studio.models.base import Base

MEDIA_WIDTHS = (480, 960, 1600)


def _stored_bytes(context: ExecutionContext) -> int:
    """Total bytes of the three stored variants, computed when a new asset is inserted."""
    params = context.get_current_parameters()
    return sum(len(params[f"variant_{width}"]) for width in MEDIA_WIDTHS)


class MediaAsset(Base):
    """One uploaded image: three WebP widths, metadata stripped, alt text before publishing."""

    __tablename__ = "studio_media_assets"
    __table_args__ = (
        CheckConstraint("content_type = 'image/webp'", name="ck_studio_media_assets_content_type"),
        CheckConstraint(
            "alt_text IS NULL OR length(alt_text) BETWEEN 1 AND 250",
            name="ck_studio_media_assets_alt_text",
        ),
        CheckConstraint("width > 0 AND height > 0", name="ck_studio_media_assets_dimensions"),
    )

    id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid4)
    alt_text: Mapped[str | None] = mapped_column(String(250), nullable=True)
    alt_text_en: Mapped[str | None] = mapped_column(String(250), nullable=True)
    content_type: Mapped[str] = mapped_column(String(32), nullable=False, default="image/webp")
    variant_480: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)
    variant_960: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)
    variant_1600: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)
    width: Mapped[int] = mapped_column(Integer, nullable=False)
    height: Mapped[int] = mapped_column(Integer, nullable=False)
    # Total bytes of the stored variants, shown in the owner's unused-image list (feature 007).
    size_bytes: Mapped[int] = mapped_column(
        Integer, nullable=False, default=_stored_bytes, server_default="0"
    )
    uploaded_by_user_id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )

    def variant(self, width: int) -> bytes:
        """Return the WebP bytes for one published width."""
        if width not in MEDIA_WIDTHS:
            raise ValueError(f"unsupported media width {width}")
        return getattr(self, f"variant_{width}")


class MediaReference(Base):
    """One place an image is used in rich text (feature 007, FR-027d, research R17).

    Each save of an item rewrites its rows in the same transaction. ``ON DELETE RESTRICT``
    makes the database refuse deleting an asset that a concurrent save just started using.
    """

    __tablename__ = "studio_media_references"
    __table_args__ = (
        CheckConstraint(
            "item_kind in ('page', 'news', 'presentation', 'appearance_footer', 'teacher_bio')",
            name="ck_studio_media_references_item_kind",
        ),
        CheckConstraint(
            "item_state in ('draft', 'published', 'previous')",
            name="ck_studio_media_references_item_state",
        ),
        Index("ix_studio_media_references_media_id", "media_id"),
    )

    media_id: Mapped[UUID] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("studio_media_assets.id", ondelete="RESTRICT"),
        primary_key=True,
    )
    item_kind: Mapped[str] = mapped_column(String(24), primary_key=True)
    item_id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True)
    item_state: Mapped[str] = mapped_column(String(16), primary_key=True)
