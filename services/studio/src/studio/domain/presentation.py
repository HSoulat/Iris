"""Read models for the public studio presentation and teacher profiles (FR-009, FR-010).

Every translatable value is returned as Localized text ``{"fr": ..., "en": ... | None}``;
the client decides which language to show (FR-052).
"""

from typing import Any
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from studio.domain.rich_text import sanitize_rich_text as _sanitize
from studio.models import MediaAsset, StudioPresentation, TeacherProfile


def localized(french: str | None, english: str | None) -> dict[str, str | None]:
    """Build the Localized text shape; an empty English value counts as missing."""
    return {"fr": french or "", "en": english or None}


def sanitize_rich_text(value: str | None) -> str | None:
    """Keep only the public rich-text allowlist shared with information pages."""
    if value is None:
        return None
    return _sanitize(value, field="introduction", strict=False)


def media_response(asset: MediaAsset | None) -> dict[str, Any] | None:
    """Describe an image without its bytes; variants are fetched from ``/media``."""
    if asset is None:
        return None
    return {
        "id": str(asset.id),
        "altText": localized(asset.alt_text, asset.alt_text_en),
        "width": asset.width,
        "height": asset.height,
    }


def presentation_response(row: StudioPresentation, hero: MediaAsset | None) -> dict[str, Any]:
    """Serialize one presentation row (draft or published) for the API."""
    info = row.practical_info or {}
    practical: dict[str, Any] = {
        "directions": localized(info.get("directions"), info.get("directions_en")),
        "openingNotes": localized(info.get("opening_notes"), info.get("opening_notes_en")),
    }
    for key in ("address", "phone", "email"):
        if info.get(key):
            practical[key] = info[key]
    return {
        "state": row.state,
        "tagline": localized(row.tagline, row.tagline_en),
        "introduction": localized(
            sanitize_rich_text(row.introduction), sanitize_rich_text(row.introduction_en)
        ),
        "homeTitle": row.home_title or None,
        "homeTitleEn": row.home_title_en or None,
        "heroImage": media_response(hero),
        "practicalInfo": practical,
        "version": row.version,
    }


async def load_presentation(
    session: AsyncSession, state: str
) -> tuple[StudioPresentation, MediaAsset | None] | None:
    """Return the presentation row in ``state`` with its hero image, if any."""
    row = await session.scalar(select(StudioPresentation).where(StudioPresentation.state == state))
    if row is None:
        return None
    hero = await session.get(MediaAsset, row.hero_media_id) if row.hero_media_id else None
    return row, hero


async def published_profiles(session: AsyncSession) -> list[TeacherProfile]:
    """Return every published teacher profile, before the active-teacher check."""
    return list(
        (
            await session.scalars(select(TeacherProfile).where(TeacherProfile.published.is_(True)))
        ).all()
    )


async def media_by_id(session: AsyncSession, ids: set[UUID]) -> dict[UUID, MediaAsset]:
    """Load the referenced images in one query."""
    if not ids:
        return {}
    rows = await session.scalars(select(MediaAsset).where(MediaAsset.id.in_(ids)))
    return {asset.id: asset for asset in rows}


def teacher_profile_response(
    profile: TeacherProfile,
    display_name: str,
    photo: MediaAsset | None,
    *,
    include_published: bool = False,
) -> dict[str, Any]:
    """Serialize a teacher profile; ``published`` is shown on admin reads only."""
    response: dict[str, Any] = {
        "teacherId": str(profile.teacher_user_id),
        "displayName": display_name,
        "bio": localized(profile.bio, profile.bio_en),
        "photo": media_response(photo),
    }
    if include_published:
        response["published"] = profile.published
    return response
