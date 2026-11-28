"""Studio images: owner/professor upload (FR-030) and public WebP variants with immutable
caching (FR-042, research §3).

The upload is ``multipart/form-data`` with ``file`` and ``altText`` (optional ``altTextEn``),
read through FastAPI's form handling (``python-multipart``). The body is capped while it is
streamed (``Content-Length`` first, then the bytes received), so a huge upload is refused
before it is spooled or reaches the decoder.
"""

import logging
from collections.abc import AsyncGenerator
from datetime import UTC, datetime
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from fastapi.responses import Response
from iris_security.authorization import Action
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.datastructures import FormData, UploadFile

from studio.api.bookings import Session
from studio.api.errors import PlanningProblem
from studio.api.public_catalog import _decode_cursor, _encode_cursor, _parse_cursor_datetime
from studio.api.support_actions import Audit
from studio.db import get_session
from studio.domain.listing import MAX_CURSOR_LENGTH
from studio.domain.media import (
    MediaInUse,
    MediaRejected,
    delete_unused,
    encode_variants,
    list_unused,
    media_max_bytes,
    too_large,
    usage_count,
)
from studio.domain.presentation import localized, media_response
from studio.identity_directory import AuditUnavailable
from studio.models import MediaAsset
from studio.models.media import MEDIA_WIDTHS
from studio.observability import media_deletions, media_rejections, media_uploads
from studio.security.teacher import Teacher, authorize

logger = logging.getLogger("studio.media")

_FORM_OVERHEAD = 64 * 1024  # multipart framing and the text fields around the file
_ALT_MAX = 250
_FIELD_MAX_BYTES = 8 * 1024  # a text field: alt text is at most 250 characters


def _body_limit() -> int:
    """The file limit plus form framing, read per request so the setting applies at once."""
    return media_max_bytes() + _FORM_OVERHEAD


_IMMUTABLE = "public, max-age=31536000, immutable"


class _CappedRequest(Request):
    """A request whose body stream is refused once it passes the file limit plus form framing."""

    async def stream(self) -> AsyncGenerator[bytes, None]:
        size = 0
        async for chunk in super().stream():
            size += len(chunk)
            if size > _body_limit():
                raise _refuse_too_large()
            yield chunk


def _refuse_too_large() -> PlanningProblem:
    media_rejections.labels(reason="too_large").inc()
    media_uploads.labels(outcome="rejected", reason="too_large").inc()
    logger.info(
        "media.upload_rejected", extra={"event": "media.upload_rejected", "reason": "too_large"}
    )
    rejected = too_large()
    return PlanningProblem(rejected.status, rejected.code, "file", rejected.detail)


router = APIRouter()


@router.get("/media/{media_id}/{width}", operation_id="getMedia")
async def get_media(
    media_id: UUID,
    width: int,
    session: Annotated[AsyncSession, Depends(get_session)],
) -> Response:
    """Serve one WebP variant; asset IDs never change content, so caching is permanent."""
    if width not in MEDIA_WIDTHS:
        raise HTTPException(status_code=422, detail="Width must be 480, 960, or 1600")
    asset = await session.get(MediaAsset, media_id)
    if asset is None:
        raise HTTPException(status_code=404, detail="Image not found")
    return Response(
        content=asset.variant(width),
        media_type="image/webp",
        headers={"Cache-Control": _IMMUTABLE},
    )


async def _read_form(request: Request) -> FormData:
    """Parse the multipart form from a capped body; called only after authorization."""
    declared = request.headers.get("content-length", "")
    if declared.isdigit() and int(declared) > _body_limit():
        raise _refuse_too_large()
    capped = _CappedRequest(request.scope, request.receive, request._send)
    return await capped.form(max_files=1, max_fields=4, max_part_size=_FIELD_MAX_BYTES)


async def _read_file(file: UploadFile) -> bytes:
    """Read the uploaded part in chunks, refusing it once it passes the file limit."""
    data = bytearray()
    while chunk := await file.read(64 * 1024):
        data += chunk
        if len(data) > media_max_bytes():
            raise too_large()
    return bytes(data)


def _text(form: FormData, name: str) -> str | None:
    value = form.get(name)
    return value if isinstance(value, str) else None


def _alt_text(value: str | None, *, required: bool) -> str | None:
    raw = (value or "").strip()
    if not raw:
        if required:
            raise MediaRejected(
                "alt_text", "media.alt_text_required", 422, "Alternative text is required"
            )
        return None
    if len(raw) > _ALT_MAX:
        raise MediaRejected(
            "alt_text",
            "media.alt_text_too_long",
            422,
            "Alternative text is limited to 250 characters",
        )
    return raw


@router.post(
    "/admin/media",
    operation_id="uploadMedia",
    status_code=status.HTTP_201_CREATED,
    tags=["Content"],
)
async def upload_media(request: Request, principal: Teacher, session: Session) -> dict[str, object]:
    """Store an uploaded image as three WebP variants without metadata (owner or professor)."""
    await authorize(
        session,
        principal,
        own_action=Action.MANAGE_OWN_CONTENT,
        owner_action=Action.MANAGE_ALL_CONTENT,
        author_user_id=principal.user_id,
    )
    form = await _read_form(request)
    try:
        file = form.get("file")
        if not isinstance(file, UploadFile):
            raise PlanningProblem(422, "media.file_required", "file", "A file is required")
        alt = _alt_text(_text(form, "altText"), required=True)
        alt_en = _alt_text(_text(form, "altTextEn"), required=False)
        encoded = encode_variants(await _read_file(file))
    except MediaRejected as rejected:
        media_rejections.labels(reason=rejected.reason).inc()
        media_uploads.labels(outcome="rejected", reason=rejected.reason).inc()
        logger.info(
            "media.upload_rejected",
            extra={"event": "media.upload_rejected", "reason": rejected.reason},
        )
        field = "altText" if rejected.reason == "alt_text" else "file"
        raise PlanningProblem(rejected.status, rejected.code, field, rejected.detail) from None
    finally:
        await form.close()
    assert principal.user_id is not None
    asset = MediaAsset(
        alt_text=alt,
        alt_text_en=alt_en,
        variant_480=encoded.variants[480],
        variant_960=encoded.variants[960],
        variant_1600=encoded.variants[1600],
        width=encoded.width,
        height=encoded.height,
        uploaded_by_user_id=principal.user_id,
    )
    session.add(asset)
    await session.commit()
    media_uploads.labels(outcome="accepted", reason="none").inc()
    logger.info("media.uploaded", extra={"event": "media.uploaded", "media_id": str(asset.id)})
    return media_response(asset) or {}


_UNUSED_PAGE_MAX = 50


async def _require_owner(session: AsyncSession, principal: Teacher) -> None:
    """Owner only, with a recent MFA sign-in (the shared ``MANAGE_ALL_CONTENT`` rule)."""
    await authorize(
        session,
        principal,
        own_action=Action.MANAGE_ALL_CONTENT,
        owner_action=Action.MANAGE_ALL_CONTENT,
    )


def _in_use(count: int) -> PlanningProblem:
    return PlanningProblem(
        409,
        "media_in_use",
        None,
        "The image is still used; remove it from its pages first",
        extension={"usageCount": count},
    )


@router.get("/admin/media/unused", operation_id="listUnusedMedia", tags=["Content"])
async def list_unused_media(
    principal: Teacher,
    session: Session,
    cursor: Annotated[str | None, Query(max_length=MAX_CURSOR_LENGTH)] = None,
    limit: Annotated[int, Query(ge=1, le=_UNUSED_PAGE_MAX)] = _UNUSED_PAGE_MAX,
) -> dict[str, object]:
    """Images nothing uses any more, newest first (owner, FR-027d)."""
    await _require_owner(session, principal)
    after = _decode_cursor(cursor, _parse_cursor_datetime, UUID) if cursor else None
    rows = await list_unused(session, after=after, limit=limit + 1)
    assets = rows[:limit]
    next_cursor = (
        _encode_cursor(_iso(assets[-1].created_at), str(assets[-1].id))
        if len(rows) > limit
        else None
    )
    return {
        "items": [
            {
                "id": str(asset.id),
                "width": asset.width,
                "height": asset.height,
                "sizeBytes": asset.size_bytes,
                "createdAt": _iso(asset.created_at),
                "alt": localized(asset.alt_text, asset.alt_text_en),
            }
            for asset in assets
        ],
        "page": {"nextCursor": next_cursor},
    }


def _iso(value: datetime) -> str:
    if value.tzinfo is None:
        value = value.replace(tzinfo=UTC)
    return value.astimezone(UTC).isoformat().replace("+00:00", "Z")


@router.delete(
    "/admin/media/{media_id}",
    operation_id="deleteMedia",
    status_code=status.HTTP_204_NO_CONTENT,
    tags=["Content"],
)
async def delete_media(
    media_id: UUID, request: Request, principal: Teacher, session: Session, audit: Audit
) -> Response:
    """Delete an unused image and record ``media.deleted`` (owner, never automatic)."""
    try:
        await _require_owner(session, principal)
    except HTTPException:
        media_deletions.labels(outcome="denied").inc()
        raise
    asset = await session.get(MediaAsset, media_id)
    if asset is None:
        raise HTTPException(404, "Image not found")
    try:
        try:
            await delete_unused(session, asset)
        except MediaInUse as used:
            await session.rollback()
            media_deletions.labels(outcome="in_use").inc()
            raise _in_use(used.usage_count) from None
        await audit.record_audit(
            "media.deleted",
            actor_id=principal.user_id,
            request_id=str(getattr(request.state, "request_id", "") or "unknown"),
            metadata={"mediaId": str(media_id)},
        )
        await session.commit()
    except AuditUnavailable:
        await session.rollback()
        raise HTTPException(
            503, "The deletion could not be recorded in the audit trail; nothing was changed"
        ) from None
    except IntegrityError:
        # PostgreSQL RESTRICT: a save started using the image after the count (FR-027d).
        await session.rollback()
        media_deletions.labels(outcome="in_use").inc()
        raise _in_use(await usage_count(session, media_id)) from None
    media_deletions.labels(outcome="deleted").inc()
    logger.info("media.deleted", extra={"event": "media.deleted", "media_id": str(media_id)})
    return Response(status_code=status.HTTP_204_NO_CONTENT)
