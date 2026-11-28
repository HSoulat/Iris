"""Studio-owned published pages and news posts."""

from datetime import datetime
from uuid import UUID, uuid4

from sqlalchemy import CheckConstraint, DateTime, Index, Integer, String, Text, Uuid, func
from sqlalchemy.orm import Mapped, mapped_column

from studio.models.base import Base


class ContentPage(Base):
    """A customizable page whose public projection includes published rows only."""

    __tablename__ = "studio_content_pages"
    __table_args__ = (
        CheckConstraint(
            "status in ('draft', 'published', 'archived')",
            name="ck_studio_content_pages_status",
        ),
        CheckConstraint("version > 0", name="ck_studio_content_pages_version"),
        Index(
            "ix_studio_content_pages_public_order",
            "status",
            "navigation_position",
            "slug",
            "id",
        ),
    )

    id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid4)
    slug: Mapped[str] = mapped_column(String(120), nullable=False, unique=True)
    title: Mapped[str] = mapped_column(String(200), nullable=False)
    title_en: Mapped[str | None] = mapped_column(String(200), nullable=True)
    body: Mapped[str] = mapped_column(Text, nullable=False)
    body_en: Mapped[str | None] = mapped_column(Text, nullable=True)
    navigation_label: Mapped[str | None] = mapped_column(String(120), nullable=True)
    navigation_label_en: Mapped[str | None] = mapped_column(String(120), nullable=True)
    navigation_position: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    status: Mapped[str] = mapped_column(String(16), nullable=False)
    created_by_user_id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), nullable=False)
    updated_by_user_id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), nullable=False)
    published_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # Set when the creator loses the teacher role (feature 007, FR-031); locks their editing.
    author_access_ended_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now()
    )


class NewsPost(Base):
    """A studio news entry, publicly visible only while published."""

    __tablename__ = "studio_news_posts"
    __table_args__ = (
        CheckConstraint(
            "status in ('draft', 'published', 'archived')",
            name="ck_studio_news_posts_status",
        ),
        CheckConstraint("version > 0", name="ck_studio_news_posts_version"),
        Index("ix_studio_news_posts_public_order", "status", "published_at", "id"),
    )

    id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid4)
    title: Mapped[str] = mapped_column(String(200), nullable=False)
    title_en: Mapped[str | None] = mapped_column(String(200), nullable=True)
    body: Mapped[str] = mapped_column(Text, nullable=False)
    body_en: Mapped[str | None] = mapped_column(Text, nullable=True)
    status: Mapped[str] = mapped_column(String(16), nullable=False)
    author_user_id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), nullable=False)
    # Defaults to the author on insert; saves set it to the editor (feature 007, FR-031).
    updated_by_user_id: Mapped[UUID] = mapped_column(
        Uuid(as_uuid=True),
        nullable=False,
        default=lambda ctx: ctx.get_current_parameters()["author_user_id"],
    )
    published_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # Set when the author loses the teacher role (feature 007, FR-031); locks their editing.
    author_access_ended_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now()
    )
