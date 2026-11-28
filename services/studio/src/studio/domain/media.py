"""Untrusted studio image uploads: validation and re-encoding (002 T122, FR-030).

Every upload is treated as hostile:

1. its size is checked **before** decoding (``STUDIO_MEDIA_MAX_BYTES``, 5 MiB by default);
2. Pillow's decompression-bomb guard is set to 64 megapixels (the 8,000 × 8,000 limit) and
   any side above 8,000 px is refused;
3. the type is detected by decoding, never from the file name or declared content type, and
   only JPEG, PNG, and WebP are accepted;
4. the image is verified, reopened, oriented, and re-encoded as WebP at 480, 960, and 1600 px
   (never upscaled), which drops all metadata (EXIF, GPS, colour profiles, text chunks).
"""

from __future__ import annotations

import io
import os
import warnings
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import datetime
from uuid import UUID

from PIL import Image, ImageOps
from sqlalchemy import and_, delete, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from studio.models.media import MEDIA_WIDTHS, MediaAsset, MediaReference
from studio.models.presentation import StudioPresentation, TeacherProfile

DEFAULT_MEDIA_MAX_BYTES = 5 * 1024 * 1024
MAX_SIDE = 8000
MAX_PIXELS = 64_000_000
_ACCEPTED_FORMATS = frozenset({"PNG", "JPEG", "WEBP"})


def media_max_bytes() -> int:
    """The upload size limit: ``STUDIO_MEDIA_MAX_BYTES`` (read per call), 5 MiB by default."""
    raw = os.environ.get("STUDIO_MEDIA_MAX_BYTES", "").strip()
    if raw.isdigit() and int(raw) > 0:
        return int(raw)
    return DEFAULT_MEDIA_MAX_BYTES


def _limit_text(limit: int) -> str:
    megabytes = limit / (1024 * 1024)
    return f"{megabytes:g} MB" if megabytes >= 1 else f"{limit // 1024} KB"


class MediaRejected(Exception):
    """The upload was refused; ``reason`` labels the rejection metric (no personal data)."""

    def __init__(self, reason: str, code: str, status: int, detail: str) -> None:
        super().__init__(detail)
        self.reason = reason
        self.code = code
        self.status = status
        self.detail = detail


@dataclass(frozen=True)
class EncodedMedia:
    """Three WebP variants ready to store as a :class:`MediaAsset`."""

    variants: dict[int, bytes]
    width: int
    height: int


def too_large() -> MediaRejected:
    detail = f"The file is larger than {_limit_text(media_max_bytes())}"
    return MediaRejected("too_large", "media.too_large", 413, detail)


def _decode(data: bytes) -> Image.Image:
    if len(data) > media_max_bytes():
        raise too_large()
    previous = Image.MAX_IMAGE_PIXELS
    Image.MAX_IMAGE_PIXELS = MAX_PIXELS
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            probe = Image.open(io.BytesIO(data))
            if probe.format not in _ACCEPTED_FORMATS:
                raise MediaRejected("type", "media.type", 415, "Unsupported image type")
            if probe.width > MAX_SIDE or probe.height > MAX_SIDE:
                raise _dimensions()
            probe.verify()
            image = Image.open(io.BytesIO(data))
            image.load()
    except MediaRejected:
        raise
    except (Image.DecompressionBombError, Image.DecompressionBombWarning):
        raise _dimensions() from None
    except Exception:  # noqa: BLE001 - any decoder failure means "not an accepted image"
        raise MediaRejected("type", "media.type", 415, "The file is not a valid image") from None
    finally:
        Image.MAX_IMAGE_PIXELS = previous
    return ImageOps.exif_transpose(image)


def _dimensions() -> MediaRejected:
    return MediaRejected(
        "dimensions", "media.dimensions", 422, "The image is larger than 8,000 × 8,000 pixels"
    )


def encode_variants(data: bytes) -> EncodedMedia:
    """Validate an upload and re-encode it as three metadata-free WebP variants."""
    image = _decode(data)
    image = image.convert("RGBA" if "A" in image.getbands() else "RGB")
    variants: dict[int, bytes] = {}
    for target in MEDIA_WIDTHS:
        width = min(target, image.width)
        height = max(1, round(image.height * width / image.width))
        resized = image.resize((width, height), Image.Resampling.LANCZOS)
        buffer = io.BytesIO()
        resized.save(buffer, format="WEBP", quality=82, method=4)
        variants[target] = buffer.getvalue()
    top_width = min(MEDIA_WIDTHS[-1], image.width)
    return EncodedMedia(
        variants=variants,
        width=top_width,
        height=max(1, round(image.height * top_width / image.width)),
    )


class MediaInUse(Exception):
    """An image cannot be deleted because something still uses it (409 ``media_in_use``)."""

    def __init__(self, usage_count: int) -> None:
        super().__init__(f"media is used {usage_count} time(s)")
        self.usage_count = usage_count


async def replace_media_references(
    session: AsyncSession,
    item_kind: str,
    item_id: UUID,
    item_state: str,
    media_ids: Iterable[UUID],
) -> None:
    """Replace the images one item uses (FR-027d), inside the caller's transaction.

    Every save of a page, news post, presentation, footer, or teacher bio calls this with the
    images its rich text now holds. It flushes but never commits, so the rows commit or roll
    back with the save itself.
    """
    await session.execute(
        delete(MediaReference).where(
            MediaReference.item_kind == item_kind,
            MediaReference.item_id == item_id,
            MediaReference.item_state == item_state,
        )
    )
    for media_id in dict.fromkeys(media_ids):
        session.add(
            MediaReference(
                media_id=media_id, item_kind=item_kind, item_id=item_id, item_state=item_state
            )
        )
    await session.flush()


async def usage_count(session: AsyncSession, media_id: UUID) -> int:
    """References to an image: rich-text rows, presentation heroes, and teacher portraits."""
    total = 0
    for column, table in (
        (MediaReference.media_id, MediaReference),
        (StudioPresentation.hero_media_id, StudioPresentation),
        (TeacherProfile.photo_media_id, TeacherProfile),
    ):
        total += (
            await session.scalar(select(func.count()).select_from(table).where(column == media_id))
            or 0
        )
    return total


async def list_unused(
    session: AsyncSession, *, after: tuple[datetime, UUID] | None, limit: int
) -> list[MediaAsset]:
    """Unused images, newest first; ``limit`` rows (callers ask for one extra to see more)."""
    used = (
        select(MediaReference.media_id)
        .union(
            select(StudioPresentation.hero_media_id).where(
                StudioPresentation.hero_media_id.is_not(None)
            ),
            select(TeacherProfile.photo_media_id).where(TeacherProfile.photo_media_id.is_not(None)),
        )
        .subquery()
    )
    statement = (
        select(MediaAsset)
        .where(MediaAsset.id.not_in(select(used.c[0])))
        .order_by(MediaAsset.created_at.desc(), MediaAsset.id.desc())
        .limit(limit)
    )
    if after is not None:
        created_at, asset_id = after
        statement = statement.where(
            or_(
                MediaAsset.created_at < created_at,
                and_(MediaAsset.created_at == created_at, MediaAsset.id < asset_id),
            )
        )
    return list((await session.scalars(statement)).all())


async def delete_unused(session: AsyncSession, asset: MediaAsset) -> None:
    """Delete an image nothing uses, counting and deleting in one transaction.

    Raises :class:`MediaInUse` when it is used. On PostgreSQL the ``RESTRICT`` foreign key also
    refuses a delete that races a save starting to use the image; that surfaces as an
    ``IntegrityError`` from the flush, which the caller maps to the same 409. Does not
    commit: the caller audits and commits.
    """
    count = await usage_count(session, asset.id)
    if count:
        raise MediaInUse(count)
    await session.delete(asset)
    await session.flush()
