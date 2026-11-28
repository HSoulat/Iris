"""Owner/professor page and news administration routes."""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Response, status
from iris_security.authorization import Action
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import and_, or_, select
from sqlalchemy.exc import IntegrityError

from studio.api.bookings import Session
from studio.api.errors import PlanningProblem
from studio.api.public_catalog import _decode_cursor, _encode_cursor, _iso, _parse_cursor_datetime
from studio.domain.content_admin import (
    ContentError,
    create_news,
    create_page,
    parse_version,
    update_news,
    update_page,
)
from studio.domain.listing import MAX_CURSOR_LENGTH, PAGE_SIZE, PageSize, SearchText, prefix_match
from studio.domain.presentation import localized
from studio.identity_directory import (
    IdentityDirectory,
    IdentityDirectoryUnavailable,
    get_identity_directory,
)
from studio.models import ContentPage, NewsPost
from studio.observability import content_save_conflicts
from studio.security.teacher import Teacher, authorize, is_owner, studio_id

router = APIRouter(tags=["Content"])
IfMatch = Annotated[str, Header(alias="If-Match")]
Directory = Annotated[IdentityDirectory, Depends(get_identity_directory)]


def content_problem(error: ContentError) -> HTTPException:
    """The HTTP problem for a content rule: coded (with ``field``) when it has a code."""
    if error.code is not None:
        return PlanningProblem(error.status_code, error.code, error.field, error.detail)
    return HTTPException(error.status_code, error.detail)


async def version_conflict(
    session,
    directory: IdentityDirectory,
    kind: str,
    version: int,
    if_match: str,
    changed_at: datetime,
    changed_by: UUID,
) -> None:
    """Refuse a stale save with 412 ``content_version_conflict`` (FR-029); count it.

    A matching version returns. The problem carries ``changedAt`` and ``changedBy``
    (``userId``, ``displayName``); the name is null when Identity cannot resolve the person.
    Shared by pages, news, presentation drafts, and teacher bios.
    """
    expected = parse_version(if_match)
    if expected is None:
        raise HTTPException(412, "If-Match must carry the resource version")
    if expected == version:
        return
    content_save_conflicts.labels(kind=kind).inc()
    try:
        names = await directory.get_active_teacher_names(await studio_id(session), {changed_by})
    except IdentityDirectoryUnavailable:
        names = {}
    raise PlanningProblem(
        412,
        "content_version_conflict",
        None,
        "The item was changed by someone else; reload and retry",
        extension={
            "changedAt": _iso(changed_at),
            "changedBy": {"userId": str(changed_by), "displayName": names.get(changed_by)},
        },
    )


def _locked(principal, author_access_ended_at: datetime | None) -> None:
    """A professor whose author access ended may not edit the item (FR-031)."""
    if not is_owner(principal) and author_access_ended_at is not None:
        raise HTTPException(403, "You are not allowed to manage this resource")


class PageInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    slug: Annotated[str, Field(min_length=1, max_length=120)]
    title: Annotated[str, Field(min_length=1, max_length=200)]
    titleEn: Annotated[str | None, Field(max_length=200)] = None  # noqa: N815
    body: Annotated[str, Field(max_length=100_000)]
    bodyEn: Annotated[str | None, Field(max_length=100_000)] = None  # noqa: N815
    navigationLabel: Annotated[str | None, Field(max_length=120)] = None  # noqa: N815
    navigationLabelEn: Annotated[str | None, Field(max_length=120)] = None  # noqa: N815
    navigationPosition: int = 0  # noqa: N815
    status: Literal["draft", "published"] = "draft"


class PagePatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    slug: Annotated[str | None, Field(max_length=120)] = None
    title: Annotated[str | None, Field(max_length=200)] = None
    titleEn: Annotated[str | None, Field(max_length=200)] = None  # noqa: N815
    body: Annotated[str | None, Field(max_length=100_000)] = None
    bodyEn: Annotated[str | None, Field(max_length=100_000)] = None  # noqa: N815
    navigationLabel: Annotated[str | None, Field(max_length=120)] = None  # noqa: N815
    navigationLabelEn: Annotated[str | None, Field(max_length=120)] = None  # noqa: N815
    navigationPosition: int | None = None  # noqa: N815
    status: Literal["draft", "published", "archived"] | None = None


class NewsInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: Annotated[str, Field(min_length=1, max_length=200)]
    titleEn: Annotated[str | None, Field(max_length=200)] = None  # noqa: N815
    body: Annotated[str, Field(max_length=100_000)]
    bodyEn: Annotated[str | None, Field(max_length=100_000)] = None  # noqa: N815
    status: Literal["draft", "published"] = "draft"


class NewsPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: Annotated[str | None, Field(max_length=200)] = None
    titleEn: Annotated[str | None, Field(max_length=200)] = None  # noqa: N815
    body: Annotated[str | None, Field(max_length=100_000)] = None
    bodyEn: Annotated[str | None, Field(max_length=100_000)] = None  # noqa: N815
    status: Literal["draft", "published", "archived"] | None = None


@router.get("/admin/pages", operation_id="listAdminPages")
async def list_admin_pages(
    principal: Teacher,
    session: Session,
    q: SearchText = None,
    status_filter: Annotated[
        Literal["draft", "published", "archived"] | None, Query(alias="status")
    ] = None,
    cursor: Annotated[str | None, Query(max_length=MAX_CURSOR_LENGTH)] = None,
    limit: PageSize = PAGE_SIZE,
) -> dict[str, Any]:
    """Owner sees every page; a professor sees only pages they created.

    Ordered by ``(navigationPosition, slug, id)`` in cursor pages of 50. ``q`` is a prefix
    match on the French or English title; ``status`` filters (FR-028).
    """
    await authorize(
        session,
        principal,
        own_action=Action.MANAGE_OWN_CONTENT,
        owner_action=Action.MANAGE_ALL_CONTENT,
        author_user_id=principal.user_id,
    )
    statement = select(ContentPage)
    if not is_owner(principal):
        statement = statement.where(
            ContentPage.created_by_user_id == principal.user_id,
            ContentPage.author_access_ended_at.is_(None),
        )
    if status_filter is not None:
        statement = statement.where(ContentPage.status == status_filter)
    match = prefix_match(q, ContentPage.title, ContentPage.title_en)
    if match is not None:
        statement = statement.where(match)
    if cursor:
        position, slug, page_id = _decode_cursor(cursor, int, str, UUID)
        statement = statement.where(
            or_(
                ContentPage.navigation_position > position,
                and_(ContentPage.navigation_position == position, ContentPage.slug > slug),
                and_(
                    ContentPage.navigation_position == position,
                    ContentPage.slug == slug,
                    ContentPage.id > page_id,
                ),
            )
        )
    rows = list(
        (
            await session.scalars(
                statement.order_by(
                    ContentPage.navigation_position, ContentPage.slug, ContentPage.id
                ).limit(limit + 1)
            )
        ).all()
    )
    visible = rows[:limit]
    next_cursor = (
        _encode_cursor(visible[-1].navigation_position, visible[-1].slug, str(visible[-1].id))
        if len(rows) > limit
        else None
    )
    return {
        "items": [page_response(page) for page in visible],
        "page": {"nextCursor": next_cursor},
    }


@router.post("/admin/pages", operation_id="createPage", status_code=status.HTTP_201_CREATED)
async def create_admin_page(
    body: PageInput, principal: Teacher, session: Session, response: Response
) -> dict[str, Any]:
    await authorize(
        session,
        principal,
        own_action=Action.MANAGE_OWN_CONTENT,
        owner_action=Action.MANAGE_ALL_CONTENT,
        author_user_id=principal.user_id,
    )
    try:
        page = await create_page(
            session, principal.user_id, body.model_dump(), owner=is_owner(principal)
        )
        await session.commit()
    except ContentError as error:
        await session.rollback()
        raise content_problem(error) from None
    except IntegrityError:
        await session.rollback()
        raise HTTPException(409, "A page with this slug already exists") from None
    response.headers["ETag"] = f'"{page.version}"'
    return page_response(page)


@router.patch("/admin/pages/{page_id}", operation_id="updatePage")
async def update_admin_page(
    page_id: UUID,
    body: PagePatch,
    principal: Teacher,
    session: Session,
    if_match: IfMatch,
    response: Response,
    directory: Directory,
) -> dict[str, Any]:
    """Edit a page. A stale ``If-Match`` gives 412 ``content_version_conflict`` (FR-029)."""
    page = await _owned_page(session, principal, page_id)
    await version_conflict(
        session, directory, "page", page.version, if_match, page.updated_at, page.updated_by_user_id
    )
    try:
        await update_page(
            session,
            page,
            principal.user_id,
            body.model_dump(exclude_unset=True),
            owner=is_owner(principal),
        )
        await session.commit()
    except ContentError as error:
        await session.rollback()
        raise content_problem(error) from None
    except IntegrityError:
        await session.rollback()
        raise HTTPException(409, "A page with this slug already exists") from None
    response.headers["ETag"] = f'"{page.version}"'
    return page_response(page)


@router.delete(
    "/admin/pages/{page_id}", operation_id="archivePage", status_code=status.HTTP_204_NO_CONTENT
)
async def archive_admin_page(page_id: UUID, principal: Teacher, session: Session) -> Response:
    """Archive (never hard-delete) so history is retained."""
    page = await _owned_page(session, principal, page_id)
    if page.status != "archived":
        await update_page(session, page, principal.user_id, {"status": "archived"})
        await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/admin/news", operation_id="listAdminNews")
async def list_admin_news(
    principal: Teacher,
    session: Session,
    q: SearchText = None,
    status_filter: Annotated[
        Literal["draft", "published", "archived"] | None, Query(alias="status")
    ] = None,
    cursor: Annotated[str | None, Query(max_length=MAX_CURSOR_LENGTH)] = None,
    limit: PageSize = PAGE_SIZE,
) -> dict[str, Any]:
    """Owner sees every post; a professor sees only their own posts.

    Newest first by ``(createdAt, id)`` in cursor pages of 50; ``q`` and ``status`` as for pages.
    """
    await authorize(
        session,
        principal,
        own_action=Action.MANAGE_OWN_CONTENT,
        owner_action=Action.MANAGE_ALL_CONTENT,
        author_user_id=principal.user_id,
    )
    statement = select(NewsPost)
    if not is_owner(principal):
        statement = statement.where(
            NewsPost.author_user_id == principal.user_id,
            NewsPost.author_access_ended_at.is_(None),
        )
    if status_filter is not None:
        statement = statement.where(NewsPost.status == status_filter)
    match = prefix_match(q, NewsPost.title, NewsPost.title_en)
    if match is not None:
        statement = statement.where(match)
    if cursor:
        created_at, post_id = _decode_cursor(cursor, _parse_cursor_datetime, UUID)
        statement = statement.where(
            or_(
                NewsPost.created_at < created_at,
                and_(NewsPost.created_at == created_at, NewsPost.id < post_id),
            )
        )
    rows = list(
        (
            await session.scalars(
                statement.order_by(NewsPost.created_at.desc(), NewsPost.id.desc()).limit(limit + 1)
            )
        ).all()
    )
    visible = rows[:limit]
    next_cursor = (
        _encode_cursor(_iso(visible[-1].created_at), str(visible[-1].id))
        if len(rows) > limit
        else None
    )
    return {
        "items": [news_response(post) for post in visible],
        "page": {"nextCursor": next_cursor},
    }


@router.post("/admin/news", operation_id="createNewsPost", status_code=status.HTTP_201_CREATED)
async def create_admin_news(
    body: NewsInput, principal: Teacher, session: Session, response: Response
) -> dict[str, Any]:
    await authorize(
        session,
        principal,
        own_action=Action.MANAGE_OWN_CONTENT,
        owner_action=Action.MANAGE_ALL_CONTENT,
        author_user_id=principal.user_id,
    )
    try:
        post = await create_news(
            session, principal.user_id, body.model_dump(), owner=is_owner(principal)
        )
        await session.commit()
    except ContentError as error:
        await session.rollback()
        raise content_problem(error) from None
    response.headers["ETag"] = f'"{post.version}"'
    return news_response(post)


@router.patch("/admin/news/{news_id}", operation_id="updateNewsPost")
async def update_admin_news(
    news_id: UUID,
    body: NewsPatch,
    principal: Teacher,
    session: Session,
    if_match: IfMatch,
    response: Response,
    directory: Directory,
) -> dict[str, Any]:
    """Edit a news post. A stale ``If-Match`` gives 412 ``content_version_conflict``."""
    post = await session.get(NewsPost, news_id)
    if post is None:
        raise HTTPException(404, "News item not found")
    await authorize(
        session,
        principal,
        own_action=Action.MANAGE_OWN_CONTENT,
        owner_action=Action.MANAGE_ALL_CONTENT,
        author_user_id=post.author_user_id,
    )
    _locked(principal, post.author_access_ended_at)
    await version_conflict(
        session, directory, "news", post.version, if_match, post.updated_at, post.updated_by_user_id
    )
    try:
        await update_news(
            session,
            post,
            principal.user_id,
            body.model_dump(exclude_unset=True),
            owner=is_owner(principal),
        )
        await session.commit()
    except ContentError as error:
        await session.rollback()
        raise content_problem(error) from None
    response.headers["ETag"] = f'"{post.version}"'
    return news_response(post)


async def _owned_page(session, principal, page_id: UUID) -> ContentPage:
    page = await session.get(ContentPage, page_id)
    if page is None:
        raise HTTPException(404, "Page not found")
    await authorize(
        session,
        principal,
        own_action=Action.MANAGE_OWN_CONTENT,
        owner_action=Action.MANAGE_ALL_CONTENT,
        author_user_id=page.created_by_user_id,
    )
    _locked(principal, page.author_access_ended_at)
    return page


def page_response(page: ContentPage) -> dict[str, Any]:
    return {
        "id": str(page.id),
        "slug": page.slug,
        "title": localized(page.title, page.title_en),
        "body": localized(page.body, page.body_en),
        "navigationLabel": localized(page.navigation_label, page.navigation_label_en),
        "navigationPosition": page.navigation_position,
        "status": page.status,
        "version": page.version,
        "publishedAt": _iso(page.published_at) if page.published_at else None,
    }


def news_response(post: NewsPost) -> dict[str, Any]:
    return {
        "id": str(post.id),
        "title": localized(post.title, post.title_en),
        "body": localized(post.body, post.body_en),
        "status": post.status,
        "authorId": str(post.author_user_id),
        "publishedAt": _iso(post.published_at) if post.published_at else None,
        "version": post.version,
    }
