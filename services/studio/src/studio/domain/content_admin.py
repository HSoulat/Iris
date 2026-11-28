"""Owner/professor content management with validated publication transitions."""

from __future__ import annotations

import re
from datetime import UTC, datetime
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from studio.domain.media import replace_media_references
from studio.domain.rich_text import (
    MAP_MISMATCH,
    RichTextError,
    map_signature,
    media_ids,
    sanitize_rich_text,
)
from studio.events.outbox import enqueue_event
from studio.models import ContentPage, MediaAsset, NewsPost, TeacherProfile
from studio.models.media import MediaReference

_SLUG = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*\Z")
_TRANSITIONS = {
    "draft": {"draft", "published", "archived"},
    "published": {"published", "draft", "archived"},
    "archived": {"archived", "draft", "published"},
}


class ContentError(Exception):
    """A content rule rejected the change; ``status_code`` maps it to the API."""

    def __init__(
        self,
        detail: str,
        status_code: int = 422,
        *,
        code: str | None = None,
        field: str | None = None,
    ) -> None:
        super().__init__(detail)
        self.detail = detail
        self.status_code = status_code
        # Stable problem code (and field) for the 007 rules; None keeps the plain detail.
        self.code = code
        self.field = field


def sanitize(body: str, field: str = "body", *, allow_map: bool = False) -> str:
    """Persist only the allowlisted rich-text subset; scripts and handlers are stripped.

    ``allow_map`` is passed by the content-page paths only (feature 011, FR-023).
    """
    try:
        return sanitize_rich_text(body, field=field, allow_map=allow_map)
    except RichTextError as error:
        raise ContentError(error.code, 422, code=error.code, field=error.field) from error


def parse_version(if_match: str) -> int | None:
    """The version an If-Match carries, or None when it is not a version."""
    try:
        return int(if_match.strip().strip("W/").strip('"'))
    except ValueError:
        return None


def check_version(current: int, if_match: str) -> None:
    """Enforce optimistic concurrency from an If-Match version/ETag."""
    try:
        expected = int(if_match.strip().strip("W/").strip('"'))
    except ValueError:
        raise ContentError("If-Match must carry the resource version", 412) from None
    if expected != current:
        raise ContentError("The resource was changed by someone else; reload and retry", 412)


async def check_media_allowed(
    session: AsyncSession,
    user_id: UUID,
    ids: list[tuple[str, str]],
    *,
    owner: bool,
) -> None:
    """Refuse images that do not exist or that a professor may not use (FR-027c).

    ``ids`` pairs each field name with a media id taken from its rich text. The owner may use
    any stored image; a professor only images they uploaded or images already used in one of
    their own pages, news posts, or teacher bio.
    """
    for field, raw in ids:
        try:
            media_id = UUID(raw)
        except ValueError:
            raise _not_allowed(field) from None
        asset = await session.get(MediaAsset, media_id)
        if asset is None:
            raise _not_allowed(field)
        if owner or asset.uploaded_by_user_id == user_id:
            continue
        if not await _used_by_own_item(session, user_id, media_id):
            raise _not_allowed(field)


def _not_allowed(field: str) -> ContentError:
    return ContentError(
        "This image cannot be used here", 422, code="media_not_allowed", field=field
    )


async def _used_by_own_item(session: AsyncSession, user_id: UUID, media_id: UUID) -> bool:
    owned = (
        ("page", select(ContentPage.id).where(ContentPage.created_by_user_id == user_id)),
        ("news", select(NewsPost.id).where(NewsPost.author_user_id == user_id)),
        (
            "teacher_bio",
            select(TeacherProfile.teacher_user_id).where(TeacherProfile.teacher_user_id == user_id),
        ),
    )
    for kind, own_ids in owned:
        found = await session.scalar(
            select(MediaReference.media_id)
            .where(
                MediaReference.media_id == media_id,
                MediaReference.item_kind == kind,
                MediaReference.item_id.in_(own_ids),
            )
            .limit(1)
        )
        if found is not None:
            return True
    return False


async def check_submitted_media(
    session: AsyncSession, user_id: UUID, owner: bool, fields: dict[str, str | None]
) -> None:
    pairs = [(field, raw) for field, html in fields.items() if html for raw in media_ids(html)]
    await check_media_allowed(session, user_id, pairs, owner=owner)


async def stored_media_ids(session: AsyncSession, htmls: list[str | None]) -> list[UUID]:
    """The stored images the given rich-text values use, in order, without repeats."""
    found: list[UUID] = []
    for html in htmls:
        for raw in media_ids(html) if html else []:
            try:
                found.append(UUID(raw))
            except ValueError:
                continue
    existing = (
        set(await session.scalars(select(MediaAsset.id).where(MediaAsset.id.in_(found))))
        if found
        else set()
    )
    return list(dict.fromkeys(media_id for media_id in found if media_id in existing))


async def _write_references(session: AsyncSession, kind: str, item: ContentPage | NewsPost) -> None:
    """Rewrite the item's image references for its current state (FR-027d).

    A published item holds ``published`` rows; a draft or archived one holds ``draft`` rows.
    The other state's rows are cleared so a state change never leaves stale usage behind.
    """
    kept = await stored_media_ids(session, [item.body, item.body_en])
    live = item.status == "published"
    await replace_media_references(session, kind, item.id, "published", kept if live else [])
    await replace_media_references(session, kind, item.id, "draft", [] if live else kept)


def _transition(item: ContentPage | NewsPost, status: str, now: datetime) -> str | None:
    if status not in _TRANSITIONS[item.status]:
        raise ContentError(f"Cannot move content from {item.status} to {status}", 409)
    previous = item.status
    item.status = status
    if status == "published" and previous != "published":
        item.published_at = now
        return "published"
    if previous == "published" and status != "published":
        return "unpublished"
    return "updated" if status == "published" else None


async def create_page(
    session: AsyncSession,
    author_id: UUID,
    data: dict[str, Any],
    now: datetime | None = None,
    *,
    owner: bool = False,
) -> ContentPage:
    """Create a draft or published page with a unique slug and sanitized body."""
    current_time = now or datetime.now(UTC)
    slug = data["slug"].strip().lower()
    if not _SLUG.fullmatch(slug) or len(slug) > 120:
        raise ContentError("Slug must be lowercase words separated by hyphens")
    page = ContentPage(
        slug=slug,
        title=_title(data["title"]),
        title_en=_optional_title(data.get("titleEn")),
        body=sanitize(data["body"], allow_map=True),
        body_en=_optional_body(data.get("bodyEn"), allow_map=True),
        navigation_label=data.get("navigationLabel"),
        navigation_label_en=_blank_to_none(data.get("navigationLabelEn")),
        navigation_position=data.get("navigationPosition", 0),
        status="draft",
        created_by_user_id=author_id,
        updated_by_user_id=author_id,
        version=1,
    )
    _check_maps_match(page.body, page.body_en)
    await check_submitted_media(
        session, author_id, owner, {"body": page.body, "bodyEn": page.body_en}
    )
    session.add(page)
    await session.flush()
    change = _transition(page, data.get("status", "draft"), current_time)
    await _write_references(session, "page", page)
    await _emit(session, "page", page.id, page.version, change, current_time)
    return page


async def update_page(
    session: AsyncSession,
    page: ContentPage,
    editor_id: UUID,
    data: dict[str, Any],
    now: datetime | None = None,
    *,
    owner: bool = False,
) -> ContentPage:
    """Apply a partial update and status transition, bumping the version once."""
    current_time = now or datetime.now(UTC)
    if "slug" in data:
        slug = data["slug"].strip().lower()
        if not _SLUG.fullmatch(slug):
            raise ContentError("Slug must be lowercase words separated by hyphens")
        page.slug = slug
    if "title" in data:
        page.title = _title(data["title"])
    if "titleEn" in data:
        page.title_en = _optional_title(data["titleEn"])
    if "body" in data:
        page.body = sanitize(data["body"], allow_map=True)
    if "bodyEn" in data:
        page.body_en = _optional_body(data["bodyEn"], allow_map=True)
    _check_maps_match(page.body, page.body_en)
    await check_submitted_media(
        session,
        editor_id,
        owner,
        {
            "body": page.body if "body" in data else None,
            "bodyEn": page.body_en if "bodyEn" in data else None,
        },
    )
    if "navigationLabel" in data:
        page.navigation_label = data["navigationLabel"]
    if "navigationLabelEn" in data:
        page.navigation_label_en = _blank_to_none(data["navigationLabelEn"])
    if "navigationPosition" in data:
        page.navigation_position = data["navigationPosition"]
    change = _transition(page, data.get("status", page.status), current_time)
    page.updated_by_user_id = editor_id
    page.version += 1
    await session.flush()
    await _write_references(session, "page", page)
    await _emit(session, "page", page.id, page.version, change or _public_edit(page), current_time)
    return page


async def create_news(
    session: AsyncSession,
    author_id: UUID,
    data: dict[str, Any],
    now: datetime | None = None,
    *,
    owner: bool = False,
) -> NewsPost:
    """Create a draft or published news post with a sanitized body."""
    current_time = now or datetime.now(UTC)
    post = NewsPost(
        title=_title(data["title"]),
        title_en=_optional_title(data.get("titleEn")),
        body=sanitize(data["body"]),
        body_en=_optional_body(data.get("bodyEn")),
        status="draft",
        author_user_id=author_id,
        version=1,
    )
    await check_submitted_media(
        session, author_id, owner, {"body": post.body, "bodyEn": post.body_en}
    )
    post.updated_by_user_id = author_id
    session.add(post)
    await session.flush()
    change = _transition(post, data.get("status", "draft"), current_time)
    await _write_references(session, "news", post)
    await _emit(session, "news", post.id, post.version, change, current_time)
    return post


async def update_news(
    session: AsyncSession,
    post: NewsPost,
    editor_id: UUID,
    data: dict[str, Any],
    now: datetime | None = None,
    *,
    owner: bool = False,
) -> NewsPost:
    """Apply a partial update and status transition, bumping the version once."""
    current_time = now or datetime.now(UTC)
    if "title" in data:
        post.title = _title(data["title"])
    if "titleEn" in data:
        post.title_en = _optional_title(data["titleEn"])
    if "body" in data:
        post.body = sanitize(data["body"])
    if "bodyEn" in data:
        post.body_en = _optional_body(data["bodyEn"])
    await check_submitted_media(
        session,
        editor_id,
        owner,
        {
            "body": post.body if "body" in data else None,
            "bodyEn": post.body_en if "bodyEn" in data else None,
        },
    )
    change = _transition(post, data.get("status", post.status), current_time)
    post.updated_by_user_id = editor_id
    post.version += 1
    await session.flush()
    await _write_references(session, "news", post)
    await _emit(session, "news", post.id, post.version, change or _public_edit(post), current_time)
    return post


def _public_edit(item: ContentPage | NewsPost) -> str | None:
    return "updated" if item.status == "published" else None


def _blank_to_none(value: str | None) -> str | None:
    """English versions are optional; an empty value means "no English" (FR-051)."""
    if value is None or not value.strip():
        return None
    return value.strip()


def _optional_title(value: str | None) -> str | None:
    return _title(value) if _blank_to_none(value) else None


def _optional_body(value: str | None, *, allow_map: bool = False) -> str | None:
    return sanitize(value, "bodyEn", allow_map=allow_map) if _blank_to_none(value) else None


def _check_maps_match(body: str, body_en: str | None) -> None:
    """Both languages of a page must hold the same maps (count, lat, lon, zoom by position)."""
    if body_en and map_signature(body) != map_signature(body_en):
        raise ContentError(MAP_MISMATCH, 422, code=MAP_MISMATCH, field="bodyEn")


def _title(value: str) -> str:
    title = value.strip()
    if not title or len(title) > 200:
        raise ContentError("Title must be 1-200 characters")
    return title


async def _emit(
    session: AsyncSession,
    kind: str,
    aggregate_id: UUID,
    version: int,
    change: str | None,
    now: datetime,
) -> None:
    if change is None:
        return
    await enqueue_event(
        session,
        event_id=uuid4(),
        event_type=f"studio.{kind}.{change}",
        aggregate_type=kind,
        aggregate_id=aggregate_id,
        aggregate_version=version,
        occurred_at=now,
    )
