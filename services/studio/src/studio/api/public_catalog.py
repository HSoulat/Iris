"""Public REST projections for studio, published content, and scheduled classes."""

import base64
import binascii
import json
import logging
from datetime import UTC, datetime
from typing import Annotated, Any, Literal
from uuid import UUID
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import and_, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from studio.db import get_session
from studio.domain.bookings import capacity_counts
from studio.domain.locations import location_names
from studio.domain.presentation import localized
from studio.domain.rich_text import sanitize_rich_text
from studio.identity_directory import (
    IdentityDirectory,
    IdentityDirectoryUnavailable,
    get_identity_directory,
)
from studio.models import ClassLevel, ClassSeries, Studio
from studio.models.class_session import ClassSession
from studio.models.content import ContentPage, NewsPost

router = APIRouter()
logger = logging.getLogger(__name__)
_MAX_CURSOR_LENGTH = 512
# Studio-local hours for the schedule time-of-day filter (FR-012).
_TIME_OF_DAY = {"morning": (0, 12), "afternoon": (12, 18), "evening": (18, 24)}
_FILTER_BATCH = 200
TimeOfDay = Literal["morning", "afternoon", "evening"]


@router.get("/studio", operation_id="getStudio")
async def get_public_studio(
    session: Annotated[AsyncSession, Depends(get_session)],
) -> dict[str, Any]:
    """Return the singleton public studio profile or a problem-detail 404."""
    studio = await session.scalar(select(Studio))
    if studio is None:
        raise HTTPException(status_code=404, detail="Studio not found")
    return {
        "id": str(studio.id),
        "name": studio.name,
        "description": studio.description,
        "timezone": studio.timezone,
        "currency": studio.currency,
        "location": studio.location,
        "secondaryLanguageEnabled": studio.secondary_language_enabled,
    }


@router.get("/pages", operation_id="listPublishedPages")
async def list_published_pages(
    session: Annotated[AsyncSession, Depends(get_session)],
    cursor: Annotated[str | None, Query(max_length=_MAX_CURSOR_LENGTH)] = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 25,
) -> dict[str, Any]:
    """List only published pages in stable navigation order."""
    statement = select(ContentPage).where(ContentPage.status == "published")
    if cursor:
        position, slug, page_id = _decode_cursor(cursor, int, str, UUID)
        statement = statement.where(
            or_(
                ContentPage.navigation_position > position,
                and_(
                    ContentPage.navigation_position == position,
                    ContentPage.slug > slug,
                ),
                and_(
                    ContentPage.navigation_position == position,
                    ContentPage.slug == slug,
                    ContentPage.id > page_id,
                ),
            )
        )
    statement = statement.order_by(
        ContentPage.navigation_position, ContentPage.slug, ContentPage.id
    ).limit(limit + 1)
    rows = list((await session.scalars(statement)).all())
    has_more = len(rows) > limit
    visible = rows[:limit]
    next_cursor = (
        _encode_cursor(
            visible[-1].navigation_position,
            visible[-1].slug,
            str(visible[-1].id),
        )
        if has_more
        else None
    )
    return {
        "items": [_page_response(page) for page in visible],
        "page": {"nextCursor": next_cursor},
    }


@router.get("/pages/{slug}", operation_id="getPublishedPage")
async def get_published_page(
    slug: str,
    session: Annotated[AsyncSession, Depends(get_session)],
) -> dict[str, Any]:
    """Return a published page by slug without disclosing draft existence."""
    page = await session.scalar(
        select(ContentPage).where(
            ContentPage.slug == slug,
            ContentPage.status == "published",
        )
    )
    if page is None:
        raise HTTPException(status_code=404, detail="Page not found")
    return _page_response(page)


@router.get("/news", operation_id="listPublishedNews")
async def list_published_news(
    session: Annotated[AsyncSession, Depends(get_session)],
    cursor: Annotated[str | None, Query(max_length=_MAX_CURSOR_LENGTH)] = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 25,
) -> dict[str, Any]:
    """List published news newest-first with a stable keyset cursor."""
    statement = select(NewsPost).where(
        NewsPost.status == "published",
        NewsPost.published_at.is_not(None),
    )
    if cursor:
        published_at, post_id = _decode_cursor(cursor, _parse_cursor_datetime, UUID)
        statement = statement.where(
            or_(
                NewsPost.published_at < published_at,
                and_(NewsPost.published_at == published_at, NewsPost.id < post_id),
            )
        )
    statement = statement.order_by(NewsPost.published_at.desc(), NewsPost.id.desc()).limit(
        limit + 1
    )
    rows = list((await session.scalars(statement)).all())
    has_more = len(rows) > limit
    visible = rows[:limit]
    next_cursor = (
        _encode_cursor(_iso(visible[-1].published_at), str(visible[-1].id)) if has_more else None
    )
    return {
        "items": [_news_response(post) for post in visible],
        "page": {"nextCursor": next_cursor},
    }


@router.get("/classes", operation_id="listClasses")
async def list_public_classes(
    session: Annotated[AsyncSession, Depends(get_session)],
    teacher_directory: Annotated[IdentityDirectory, Depends(get_identity_directory)],
    from_: Annotated[datetime | None, Query(alias="from")] = None,
    to: datetime | None = None,
    teacher: UUID | None = None,
    level: UUID | None = None,
    time: TimeOfDay | None = None,
    cursor: Annotated[str | None, Query(max_length=_MAX_CURSOR_LENGTH)] = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 25,
) -> dict[str, Any]:
    """List scheduled classes in a range, filtered by teacher, level, and studio-local time."""
    starts_after = _aware_utc(from_ or datetime.now(UTC), "from")
    ends_before = _aware_utc(to, "to") if to is not None else None
    if ends_before is not None and ends_before <= starts_after:
        raise HTTPException(status_code=422, detail="'to' must be later than 'from'")
    statement = select(ClassSession).where(
        ClassSession.status == "scheduled",
        ClassSession.starts_at >= starts_after,
    )
    if ends_before is not None:
        statement = statement.where(ClassSession.starts_at < ends_before)
    if teacher is not None:
        statement = statement.where(ClassSession.teacher_user_id == teacher)
    if level is not None:
        statement = statement.where(ClassSession.level_id == level)
    position: tuple[datetime, UUID] | None = None
    if cursor:
        position = _decode_cursor(cursor, _parse_cursor_datetime, UUID)
    statement = statement.order_by(ClassSession.starts_at, ClassSession.id)

    # The time-of-day filter depends on each class's own time zone, so it is applied here;
    # the window is at most a few weeks of classes, read in keyset batches.
    rows: list[ClassSession] = []
    while len(rows) <= limit:
        batch_statement = statement
        if position is not None:
            starts_at, class_id = position
            batch_statement = batch_statement.where(
                or_(
                    ClassSession.starts_at > starts_at,
                    and_(ClassSession.starts_at == starts_at, ClassSession.id > class_id),
                )
            )
        batch = list((await session.scalars(batch_statement.limit(_FILTER_BATCH))).all())
        rows.extend(item for item in batch if time is None or _in_time_of_day(item, time))
        if len(batch) < _FILTER_BATCH:
            break
        position = (batch[-1].starts_at, batch[-1].id)
    has_more = len(rows) > limit
    visible = rows[:limit]
    next_cursor = (
        _encode_cursor(_iso(visible[-1].starts_at), str(visible[-1].id)) if has_more else None
    )
    teacher_names = await _resolve_teacher_names(session, visible, teacher_directory)
    return {
        "items": await class_responses(session, visible, teacher_names),
        "page": {"nextCursor": next_cursor},
    }


@router.get("/classes/{class_id}", operation_id="getClass")
async def get_public_class(
    class_id: UUID,
    session: Annotated[AsyncSession, Depends(get_session)],
    teacher_directory: Annotated[IdentityDirectory, Depends(get_identity_directory)],
) -> dict[str, Any]:
    """Return a scheduled class and its public availability."""
    item = await session.scalar(
        select(ClassSession).where(
            ClassSession.id == class_id,
            ClassSession.status == "scheduled",
        )
    )
    if item is None:
        raise HTTPException(status_code=404, detail="Class not found")
    teacher_names = await _resolve_teacher_names(session, [item], teacher_directory)
    return (await class_responses(session, [item], teacher_names))[0]


def _in_time_of_day(item: ClassSession, time: str) -> bool:
    start_hour, end_hour = _TIME_OF_DAY[time]
    local_start = _aware_utc(_as_aware(item.starts_at), "startsAt").astimezone(
        ZoneInfo(item.studio_timezone)
    )
    return start_hour <= local_start.hour < end_hour


def _as_aware(value: datetime) -> datetime:
    return value.replace(tzinfo=UTC) if value.tzinfo is None else value


async def _locations_for(session: AsyncSession, items: list[ClassSession]) -> dict[UUID, str]:
    """Location display names for a page of classes, in one query (feature 004)."""
    return await location_names(session, (item.location_id for item in items))


async def _series_sizes_for(session: AsyncSession, items: list[ClassSession]) -> dict[UUID, int]:
    """Current class count of each series on the page ("Cours 4 sur 10")."""
    ids = {item.series_id for item in items if item.series_id is not None}
    if not ids:
        return {}
    rows = await session.execute(
        select(ClassSeries.id, ClassSeries.class_count).where(ClassSeries.id.in_(ids))
    )
    return {series_id: count for series_id, count in rows.all()}


async def class_responses(
    session: AsyncSession, items: list[ClassSession], teacher_names: dict[UUID, str]
) -> list[dict[str, Any]]:
    """Serialise a page of classes with booked counts, levels, locations, and series sizes."""
    used = await capacity_counts(session, [item.id for item in items], datetime.now(UTC))
    levels = await _levels_for(session, items)
    locations = await _locations_for(session, items)
    sizes = await _series_sizes_for(session, items)
    return [
        _class_response(
            item,
            teacher_names[item.teacher_user_id],
            used.get(item.id, 0),
            levels.get(item.level_id),
            location_name=locations.get(item.location_id, "") if item.location_id else "",
            series_size=sizes.get(item.series_id) if item.series_id else None,
        )
        for item in items
    ]


async def _levels_for(session: AsyncSession, items: list[ClassSession]) -> dict[UUID, ClassLevel]:
    ids = {item.level_id for item in items if item.level_id is not None}
    if not ids:
        return {}
    rows = await session.scalars(select(ClassLevel).where(ClassLevel.id.in_(ids)))
    return {level.id: level for level in rows}


def level_response(level: ClassLevel) -> dict[str, Any]:
    """Serialize a level for schedules and filters (FR-064)."""
    return {
        "id": str(level.id),
        "name": localized(level.name_fr, level.name_en),
        "position": level.position,
        "status": level.status,
    }


def _page_response(page: ContentPage) -> dict[str, Any]:
    response: dict[str, Any] = {
        "id": str(page.id),
        "slug": page.slug,
        "title": localized(page.title, page.title_en),
        "body": localized(
            _sanitize(page.body, allow_map=True),
            _sanitize(page.body_en, allow_map=True) if page.body_en else None,
        ),
        "navigationPosition": page.navigation_position,
        "status": page.status,
        "version": page.version,
        "publishedAt": _iso(page.published_at) if page.published_at else None,
    }
    # The contract types navigationLabel as an optional non-null string.
    if page.navigation_label is not None:
        response["navigationLabel"] = localized(page.navigation_label, page.navigation_label_en)
    return response


def _news_response(post: NewsPost) -> dict[str, Any]:
    return {
        "id": str(post.id),
        "title": localized(post.title, post.title_en),
        "body": localized(_sanitize(post.body), _sanitize(post.body_en) if post.body_en else None),
        "status": post.status,
        "authorId": str(post.author_user_id),
        "publishedAt": _iso(post.published_at) if post.published_at else None,
        "version": post.version,
    }


async def _resolve_teacher_names(
    session: AsyncSession,
    items: list[ClassSession],
    teacher_directory: IdentityDirectory,
) -> dict[UUID, str]:
    teacher_ids = {item.teacher_user_id for item in items}
    if not teacher_ids:
        return {}
    studio_id = await session.scalar(select(Studio.id))
    if studio_id is None:
        raise HTTPException(status_code=503, detail="Teacher information is unavailable")
    try:
        return await teacher_directory.get_teacher_display_names(studio_id, teacher_ids)
    except IdentityDirectoryUnavailable as error:
        logger.warning(
            "Public class teacher details are unavailable",
            exc_info=error,
            extra={"teacher_count": len(teacher_ids)},
        )
        raise HTTPException(
            status_code=503,
            detail="Teacher information is temporarily unavailable",
        ) from error


def _class_response(
    item: ClassSession,
    teacher_name: str,
    booked: int = 0,
    level: ClassLevel | None = None,
    *,
    location_name: str = "",
    series_size: int | None = None,
) -> dict[str, Any]:
    return {
        "id": str(item.id),
        "title": localized(item.title, item.title_en),
        "description": localized(item.description, item.description_en),
        "level": (
            {"id": str(level.id), "name": localized(level.name_fr, level.name_en)}
            if level is not None
            else None
        ),
        "teacherId": str(item.teacher_user_id),
        "teacherName": teacher_name,
        "startsAt": _iso(item.starts_at),
        "endsAt": _iso(item.ends_at),
        "timezone": item.studio_timezone,
        # The location's display name keeps public and student readers unchanged (feature 004).
        "location": location_name,
        "locationId": str(item.location_id) if item.location_id else None,
        "capacity": item.capacity,
        "bookedCount": booked,
        "availableCount": max(item.capacity - booked, 0),
        "priceMinor": item.price_minor,
        # Every pass offer in feature 001 covers every class (eligibility "all_students").
        "passEligible": True,
        "status": item.status,
        "version": item.version,
        "seriesId": str(item.series_id) if item.series_id else None,
        "seriesPosition": item.series_position,
        "seriesSize": series_size,
        "seriesCustomized": bool(item.series_customized),
    }


def _sanitize(body: str, *, allow_map: bool = False) -> str:
    return sanitize_rich_text(body, field="body", strict=False, allow_map=allow_map)


def _encode_cursor(*parts: object) -> str:
    payload = json.dumps(parts, separators=(",", ":"), ensure_ascii=True).encode("utf-8")
    return base64.urlsafe_b64encode(payload).decode("ascii").rstrip("=")


def _decode_cursor(cursor: str, *converters: Any) -> tuple[Any, ...]:
    try:
        padded_cursor = cursor + "=" * (-len(cursor) % 4)
        decoded = base64.b64decode(padded_cursor, altchars=b"-_", validate=True)
        values = json.loads(decoded)
        if not isinstance(values, list) or len(values) != len(converters):
            raise ValueError
        converted = tuple(
            converter(value) for converter, value in zip(converters, values, strict=True)
        )
    except (binascii.Error, json.JSONDecodeError, TypeError, ValueError) as error:
        raise HTTPException(status_code=400, detail="Invalid pagination cursor") from error
    return converted


def _parse_cursor_datetime(value: object) -> datetime:
    if not isinstance(value, str):
        raise ValueError("Cursor timestamp must be a string")
    return _aware_utc(datetime.fromisoformat(value.replace("Z", "+00:00")), "cursor")


def _aware_utc(value: datetime, name: str) -> datetime:
    if value.tzinfo is None or value.utcoffset() is None:
        raise HTTPException(status_code=422, detail=f"'{name}' must include a timezone")
    return value.astimezone(UTC)


def _iso(value: datetime) -> str:
    normalized = (
        value.replace(tzinfo=UTC) if value.tzinfo is None else _aware_utc(value, "timestamp")
    )
    return normalized.isoformat().replace("+00:00", "Z")
