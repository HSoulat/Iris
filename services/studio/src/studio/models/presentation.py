"""Public presentation of the studio and teachers' public profiles (FR-029, FR-010)."""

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
    String,
    Text,
    UniqueConstraint,
    Uuid,
    false,
    func,
)
from sqlalchemy.orm import Mapped, mapped_column

from studio.models.base import Base

PRESENTATION_STATES = ("draft", "published")


class StudioPresentation(Base):
    """Tagline, introduction, hero image, and practical information; one draft, one published."""

    __tablename__ = "studio_presentations"
    __table_args__ = (
        CheckConstraint("state in ('draft', 'published')", name="ck_studio_presentations_state"),
        CheckConstraint(
            "length(tagline) BETWEEN 1 AND 140", name="ck_studio_presentations_tagline"
        ),
        CheckConstraint(
            "length(introduction) BETWEEN 1 AND 2000",
            name="ck_studio_presentations_introduction",
        ),
        CheckConstraint(
            "introduction_en IS NULL OR length(introduction_en) <= 2000",
            name="ck_studio_presentations_introduction_en",
        ),
        CheckConstraint("version > 0", name="ck_studio_presentations_version"),
        UniqueConstraint("state", name="uq_studio_presentations_state"),
    )

    id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid4)
    state: Mapped[str] = mapped_column(String(16), nullable=False)
    tagline: Mapped[str] = mapped_column(String(140), nullable=False)
    tagline_en: Mapped[str | None] = mapped_column(String(140), nullable=True)
    introduction: Mapped[str] = mapped_column(Text, nullable=False)
    introduction_en: Mapped[str | None] = mapped_column(Text, nullable=True)
    hero_media_id: Mapped[UUID | None] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("studio_media_assets.id"), nullable=True
    )
    # {address, directions, directions_en, phone, email, opening_notes, opening_notes_en}
    practical_info: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)
    # Optional home-page title (feature 007, US13); the 80-character limit is enforced by the API.
    home_title: Mapped[str | None] = mapped_column(Text, nullable=True)
    home_title_en: Mapped[str | None] = mapped_column(Text, nullable=True)
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    updated_by_user_id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now()
    )


class TeacherProfile(Base):
    """A teacher's public photo and bio; shown only when published and the teacher is active."""

    __tablename__ = "studio_teacher_profiles"
    __table_args__ = (
        CheckConstraint("length(bio) <= 600", name="ck_studio_teacher_profiles_bio"),
        CheckConstraint(
            "bio_en IS NULL OR length(bio_en) <= 600", name="ck_studio_teacher_profiles_bio_en"
        ),
    )

    teacher_user_id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True)
    bio: Mapped[str] = mapped_column(String(600), nullable=False, default="", server_default="")
    bio_en: Mapped[str | None] = mapped_column(String(600), nullable=True)
    photo_media_id: Mapped[UUID | None] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("studio_media_assets.id"), nullable=True
    )
    published: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=false()
    )
    # Optimistic-concurrency version for If-Match (feature 007, FR-029).
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=1, server_default="1")
    updated_by_user_id: Mapped[UUID | None] = mapped_column(Uuid(as_uuid=True), nullable=True)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now()
    )
