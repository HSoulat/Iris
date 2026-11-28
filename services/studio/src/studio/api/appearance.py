"""Website appearance routes (feature 005): public reads and the owner's Appearance editor.

Public routes need no authentication and only ever return the **published** appearance
(FR-015). ``/appearance`` and ``/appearance.css`` are revalidated on every load
(``Cache-Control: no-cache`` with the published version as ETag), so the first page load after
a publish shows it (FR-027, research §2).

Admin routes are owner-only; writes also require a recent multi-factor sign-in
(``MANAGE_STUDIO``) and ``If-Match`` with the shared draft's version (FR-001, FR-018).
"""

from __future__ import annotations

import hashlib
import json
import logging
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Header, HTTPException, Request, Response
from fastapi.responses import JSONResponse, RedirectResponse
from iris_security.authorization import Action, Principal
from sqlalchemy.ext.asyncio import AsyncSession

from studio.api.bookings import Session
from studio.api.errors import PlanningProblem
from studio.api.support_actions import Audit
from studio.domain import appearance as domain
from studio.domain.brand_images import ICON_MAX_BYTES, LOGO_MAX_BYTES
from studio.domain.palette import ROLE_NAMES, TOKEN_NAMES, palette_result
from studio.identity_directory import (
    IdentityDirectory,
    IdentityDirectoryUnavailable,
    get_identity_directory,
)
from studio.models import BrandAsset
from studio.observability import boot_fragment_requests
from studio.security.teacher import Owner, authorize, studio_id

router = APIRouter(tags=["Appearance"])
logger = logging.getLogger("studio.appearance")

IfMatch = Annotated[str, Header(alias="If-Match")]
Directory = Annotated[IdentityDirectory, Depends(get_identity_directory)]
IfNoneMatch = Annotated[str | None, Header(alias="If-None-Match")]
Variant = Literal["default", "small"]
_NO_CACHE = "no-cache"
_IMMUTABLE = "public, max-age=31536000, immutable"
_PRIVATE = "private, no-store"


def _log(event: str, request: Request, **fields: int | str | bool) -> None:
    """One structured ``appearance.*`` event: versions, kinds, and codes only (Constitution VI)."""
    logger.info(
        event,
        extra={
            "event": event,
            "request_id": getattr(request.state, "request_id", None),
            **fields,
        },
    )


def _request_id(request: Request) -> str:
    return str(getattr(request.state, "request_id", "") or "unknown")


def _etag(value: int | str) -> str:
    return f'"{value}"'


def _not_modified(if_none_match: str | None, etag: str) -> bool:
    if not if_none_match:
        return False
    candidates = {part.strip().removeprefix("W/") for part in if_none_match.split(",")}
    return etag in candidates or "*" in candidates


async def _authorize_write(session: AsyncSession, principal: Principal) -> None:
    await authorize(
        session, principal, own_action=Action.MANAGE_STUDIO, owner_action=Action.MANAGE_STUDIO
    )


async def _editor(session: AsyncSession) -> JSONResponse:
    body = await domain.editor_response(session)
    return JSONResponse(body, headers={"ETag": _etag(body["draft"]["version"])})


# ---------------------------------------------------------------------------------------------
# Public reads


def _published_tag(body: dict[str, Any]) -> str:
    """``<version>-<flag>-<name hash>``: the flag and the studio name change without a new
    appearance version, so both join the ETag (the hash keeps the name out of headers)."""
    name_hash = hashlib.sha256(body["studioName"].encode()).hexdigest()[:8]
    return f"{body['version']}-{int(body['secondaryLanguageEnabled'])}-{name_hash}"


def _escape_json(value: dict[str, Any]) -> str:
    """JSON safe inside a ``<script>`` data block: ``<``, ``>``, and ``&`` become ``\\uXXXX``."""
    text = json.dumps(value, separators=(",", ":"), ensure_ascii=False)
    return text.replace("<", "\\u003c").replace(">", "\\u003e").replace("&", "\\u0026")


@router.get("/appearance", operation_id="getPublishedAppearance")
async def get_published_appearance(session: Session, if_none_match: IfNoneMatch = None) -> Response:
    """The published appearance, or the Iris default (``isDefault``) when nothing is published."""
    body = await domain.published_response(session)
    etag = _etag(_published_tag(body))
    headers = {"ETag": etag, "Cache-Control": _NO_CACHE}
    if _not_modified(if_none_match, etag):
        return Response(status_code=304, headers=headers)
    return JSONResponse(body, headers=headers)


def render_stylesheet(tokens: dict[str, dict[str, str]] | None) -> str:
    """The published colour tokens as CSS custom properties (research §2).

    Uniwind's web runtime puts ``light`` or ``dark`` on ``<html>`` before the app renders;
    ``:root.light`` / ``:root.dark`` outrank the bundle's ``.light`` / ``.dark`` rules. The
    ``:not`` fallbacks cover the moment before JavaScript runs in Automatic mode. Everything is
    screen-only, so printing keeps global.css's light Iris variables (FR-043).
    """
    if tokens is None:
        return "/* iris default */\n"

    def block(selector: str, theme: str, indent: str = "  ") -> str:
        lines = [
            f"{indent}  --color-{name}: {tokens[theme][name]};"
            for name in (*TOKEN_NAMES, *ROLE_NAMES)
        ]
        return f"{indent}{selector} {{\n" + "\n".join(lines) + f"\n{indent}}}\n"

    return (
        "/* Published studio appearance (feature 005). */\n"
        "@media screen {\n"
        + block(":root:not(.light):not(.dark)", "light")
        + "  @media (prefers-color-scheme: dark) {\n"
        + block(":root:not(.light):not(.dark)", "dark", "    ")
        + "  }\n"
        + block(":root.light", "light")
        + block(":root.dark", "dark")
        + "}\n"
    )


@router.get("/appearance.css", operation_id="getPublishedAppearanceStylesheet")
async def get_published_appearance_stylesheet(
    session: Session, if_none_match: IfNoneMatch = None
) -> Response:
    """Render-blocking stylesheet of the published colours; empty when nothing is published."""
    row = await domain.published_state(session)
    etag = _etag(row.version if row else 0)
    headers = {"ETag": etag, "Cache-Control": _NO_CACHE}
    if _not_modified(if_none_match, etag):
        return Response(status_code=304, headers=headers)
    return Response(
        render_stylesheet(row.tokens if row else None),
        media_type="text/css",
        headers=headers,
    )


@router.get("/appearance/boot-fragment", operation_id="getAppearanceBootFragment")
async def get_appearance_boot_fragment(session: Session) -> Response:
    """Inline colours and boot data for the web shell's server-side include (feature 007, R9).

    Same published data as ``/appearance``; the owner-written studio name is escaped so it
    cannot close the tag. Revalidated on every load.
    """
    try:
        body = await domain.published_response(session)
        data = {
            "studioName": body["studioName"],
            "secondaryLanguageEnabled": body["secondaryLanguageEnabled"],
            "version": body["version"],
        }
        html = (
            f"<style>\n{render_stylesheet(body['tokens'])}</style>\n"
            f'<script type="application/json" id="iris-boot">{_escape_json(data)}</script>\n'
        )
    except Exception:
        boot_fragment_requests.labels(outcome="error").inc()
        raise
    boot_fragment_requests.labels(outcome="ok").inc()
    return Response(html, media_type="text/html", headers={"Cache-Control": _NO_CACHE})


@router.get("/appearance/icon", operation_id="getPublishedBrowserIcon", response_model=None)
async def get_published_browser_icon(
    session: Session, if_none_match: IfNoneMatch = None
) -> Response:
    """The published 32 px icon, or a redirect to the bundled Iris icon (FR-023)."""
    row = await domain.published_state(session)
    asset = await session.get(BrandAsset, row.icon_asset_id) if row and row.icon_asset_id else None
    if asset is None or asset.data_small is None:
        return RedirectResponse(
            "/favicon.png", status_code=307, headers={"Cache-Control": _NO_CACHE}
        )
    etag = _etag(asset.id)
    headers = {"ETag": etag, "Cache-Control": _NO_CACHE}
    if _not_modified(if_none_match, etag):
        return Response(status_code=304, headers=headers)
    return Response(asset.data_small, media_type="image/png", headers=headers)


def _asset_bytes(asset: BrandAsset, variant: str) -> bytes:
    if variant == "small":
        if asset.data_small is None:
            raise HTTPException(422, "Only icons have a small variant")
        return asset.data_small
    return asset.data


@router.get("/appearance/assets/{asset_id}/{variant}", operation_id="getPublishedBrandAsset")
async def get_published_brand_asset(asset_id: UUID, variant: Variant, session: Session) -> Response:
    """A logo or icon used by the published appearance; draft-only images are never served."""
    row = await domain.published_state(session)
    if row is None or asset_id not in {row.logo_asset_id, row.icon_asset_id}:
        raise HTTPException(404, "Image not found")
    asset = await session.get(BrandAsset, asset_id)
    if asset is None:
        raise HTTPException(404, "Image not found")
    return Response(
        _asset_bytes(asset, variant),
        media_type=asset.content_type if variant == "default" else "image/png",
        headers={"Cache-Control": _IMMUTABLE},
    )


# ---------------------------------------------------------------------------------------------
# Owner editor


@router.get("/admin/appearance", operation_id="getAppearanceEditor")
async def get_appearance_editor(principal: Owner, session: Session) -> JSONResponse:
    """Draft, publication state, and presets (owner)."""
    del principal
    return await _editor(session)


@router.post("/admin/appearance/palette-preview", operation_id="previewAppearancePalette")
async def preview_appearance_palette(body: dict[str, Any], principal: Owner) -> dict[str, Any]:
    """Derive and check a palette without saving (debounced live preview, research §3)."""
    del principal
    # The optional 007 colour settings ride along with the palette (FR-097..FR-099).
    colour_keys = {name: body[name] for name in domain.COLOUR_FIELDS if name in body}
    palette_body = {key: value for key, value in body.items() if key not in domain.COLOUR_FIELDS}
    settings = domain.parse_colour_settings(colour_keys)
    values = domain.parse_palette(
        palette_body, settings, explicit_secondary="secondaryColor" in colour_keys
    )
    return palette_result(
        values["palette_kind"],
        preset_id=values["preset_id"],
        main=values["main_color"],
        accent=values["accent_color"],
        secondary=values["secondary_color"],
        intensity=values["color_intensity"] if colour_keys else None,
        header=values["header_color"] if colour_keys else None,
        footer=values["footer_color"] if colour_keys else None,
    )


async def _name_the_author(
    problem: PlanningProblem, session: AsyncSession, directory: IdentityDirectory
) -> None:
    """Fill ``changedBy.displayName`` of a stale-save 412; null when Identity cannot say."""
    changed_by = (problem.extension or {}).get("changedBy")
    if not changed_by:
        return
    try:
        names = await directory.get_active_teacher_names(
            await studio_id(session), {UUID(changed_by["userId"])}
        )
    except IdentityDirectoryUnavailable:
        return
    changed_by["displayName"] = names.get(UUID(changed_by["userId"]))


@router.put("/admin/appearance/draft", operation_id="saveAppearanceDraft")
async def save_appearance_draft(
    body: domain.AppearanceDraftInput,
    principal: Owner,
    session: Session,
    request: Request,
    if_match: IfMatch,
    directory: Directory,
) -> JSONResponse:
    """Save the shared draft; a palette that fails contrast may be saved, not published."""
    await _authorize_write(session, principal)
    try:
        draft = await domain.save_draft(session, principal, body, if_match)
    except PlanningProblem as problem:
        await session.rollback()
        if problem.status_code == 412:
            await _name_the_author(problem, session, directory)
        raise
    version, passes = draft.version, draft.contrast_passes
    await session.commit()
    _log("appearance.draft_saved", request, version=version, contrast_passes=passes)
    return await _editor(session)


@router.post("/admin/appearance/publish", operation_id="publishAppearance")
async def publish_appearance(
    principal: Owner,
    session: Session,
    audit: Audit,
    request: Request,
    if_match: IfMatch,
) -> JSONResponse:
    """Publish the draft atomically after recording it in the security log (FR-002)."""
    await _authorize_write(session, principal)
    try:
        published, previous = await domain.publish(
            session, principal, if_match, audit, _request_id(request)
        )
    except PlanningProblem:
        await session.rollback()
        raise
    await session.commit()
    _log("appearance.published", request, published_version=published, previous_version=previous)
    return await _editor(session)


async def _draft_action(
    session: AsyncSession, principal: Principal, request: Request, action, event: str, if_match: str
) -> JSONResponse:
    await _authorize_write(session, principal)
    draft = await action(session, principal, if_match)
    version = draft.version
    await session.commit()
    _log(event, request, version=version)
    return await _editor(session)


@router.post("/admin/appearance/draft/discard", operation_id="discardAppearanceDraft")
async def discard_appearance_draft(
    principal: Owner, session: Session, request: Request, if_match: IfMatch
) -> JSONResponse:
    """Reset the draft to the published appearance (or the Iris default if none)."""
    return await _draft_action(
        session, principal, request, domain.discard_draft, "appearance.draft_discarded", if_match
    )


@router.post("/admin/appearance/draft/restore-default", operation_id="restoreDefaultAppearance")
async def restore_default_appearance(
    principal: Owner, session: Session, request: Request, if_match: IfMatch
) -> JSONResponse:
    """Reset the whole draft to the original Iris appearance."""
    return await _draft_action(
        session, principal, request, domain.restore_default, "appearance.default_restored", if_match
    )


@router.post("/admin/appearance/draft/restore-previous", operation_id="restorePreviousAppearance")
async def restore_previous_appearance(
    principal: Owner, session: Session, request: Request, if_match: IfMatch
) -> JSONResponse:
    """Copy the previously published appearance into the draft."""
    return await _draft_action(
        session,
        principal,
        request,
        domain.restore_previous,
        "appearance.previous_restored",
        if_match,
    )


async def _read_capped(request: Request, limit: int) -> bytes:
    """Read the raw request body, refusing it as soon as it passes ``limit`` bytes."""
    declared = request.headers.get("content-length", "")
    if declared.isdigit() and int(declared) > limit:
        raise PlanningProblem(413, "appearance.image_too_large", "file", "The file is too large")
    chunks: list[bytes] = []
    size = 0
    async for chunk in request.stream():
        size += len(chunk)
        if size > limit:
            raise PlanningProblem(
                413, "appearance.image_too_large", "file", "The file is too large"
            )
        chunks.append(chunk)
    return b"".join(chunks)


async def _upload(
    kind: str, principal: Principal, session: AsyncSession, request: Request, if_match: str
) -> JSONResponse:
    await _authorize_write(session, principal)
    limit = LOGO_MAX_BYTES if kind == "logo" else ICON_MAX_BYTES
    try:
        data = await _read_capped(request, limit)
        draft = await domain.set_brand_image(session, principal, kind, data, if_match)
    except PlanningProblem as problem:
        await session.rollback()
        if problem.code.startswith("appearance.image_"):
            _log(
                "appearance.upload_rejected",
                request,
                kind=kind,
                code=problem.code,
                byte_size=int(request.headers.get("content-length", "0") or 0),
            )
        raise
    version = draft.version
    await session.commit()
    _log("appearance.image_uploaded", request, kind=kind, version=version)
    return await _editor(session)


async def _remove(
    kind: str, principal: Principal, session: AsyncSession, request: Request, if_match: str
) -> JSONResponse:
    await _authorize_write(session, principal)
    draft = await domain.set_brand_image(session, principal, kind, None, if_match)
    version = draft.version
    await session.commit()
    _log("appearance.image_removed", request, kind=kind, version=version)
    return await _editor(session)


@router.post("/admin/appearance/draft/logo", operation_id="uploadAppearanceLogo")
async def upload_appearance_logo(
    principal: Owner, session: Session, request: Request, if_match: IfMatch
) -> JSONResponse:
    """Upload or replace the draft logo (raw PNG, JPEG, or WebP body ≤ 2 MB)."""
    return await _upload("logo", principal, session, request, if_match)


@router.delete("/admin/appearance/draft/logo", operation_id="removeAppearanceLogo")
async def remove_appearance_logo(
    principal: Owner, session: Session, request: Request, if_match: IfMatch
) -> JSONResponse:
    """Remove the draft logo; the header shows the studio name."""
    return await _remove("logo", principal, session, request, if_match)


@router.post("/admin/appearance/draft/icon", operation_id="uploadAppearanceIcon")
async def upload_appearance_icon(
    principal: Owner, session: Session, request: Request, if_match: IfMatch
) -> JSONResponse:
    """Upload or replace the draft browser-tab icon (raw body ≤ 1 MB, at least 32 × 32)."""
    return await _upload("icon", principal, session, request, if_match)


@router.delete("/admin/appearance/draft/icon", operation_id="removeAppearanceIcon")
async def remove_appearance_icon(
    principal: Owner, session: Session, request: Request, if_match: IfMatch
) -> JSONResponse:
    """Remove the draft icon; the Iris icon is used."""
    return await _remove("icon", principal, session, request, if_match)


@router.get("/admin/appearance/assets/{asset_id}/{variant}", operation_id="getAdminBrandAsset")
async def get_admin_brand_asset(
    asset_id: UUID, variant: Variant, principal: Owner, session: Session
) -> Response:
    """Any stored logo or icon, for the draft preview (owner, never cached)."""
    del principal
    asset = await session.get(BrandAsset, asset_id)
    if asset is None:
        raise HTTPException(404, "Image not found")
    return Response(
        _asset_bytes(asset, variant),
        media_type=asset.content_type if variant == "default" else "image/png",
        headers={"Cache-Control": _PRIVATE},
    )
