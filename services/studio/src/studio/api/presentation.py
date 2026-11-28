"""Public presentation and teacher-profile reads (FR-009, FR-010), and the owner's draft, save,
and publish operations plus teacher-profile editing (FR-029).

``GET /teachers`` reaches studio through an exact-path ingress rule, because identity owns the
rest of the ``/api/v1/teachers`` prefix (tasks T035).
"""

import logging
from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Depends, Header, HTTPException, Response
from iris_security.authorization import Action
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from studio.api.bookings import Session
from studio.api.content_admin import content_problem, version_conflict
from studio.api.errors import PlanningProblem
from studio.db import get_session
from studio.domain.content_admin import (
    ContentError,
    check_submitted_media,
    sanitize,
    stored_media_ids,
)
from studio.domain.media import replace_media_references
from studio.domain.presentation import (
    load_presentation,
    localized,
    media_by_id,
    media_response,
    presentation_response,
    published_profiles,
    teacher_profile_response,
)
from studio.identity_directory import (
    IdentityDirectory,
    IdentityDirectoryUnavailable,
    get_identity_directory,
)
from studio.models import MediaAsset, Studio, StudioPresentation, TeacherProfile
from studio.security.teacher import Owner, Teacher, authorize, is_owner, studio_id

router = APIRouter()
logger = logging.getLogger(__name__)
IfMatch = Annotated[str, Header(alias="If-Match")]

_TAGLINE_MAX = 140
_INTRODUCTION_MAX = 2000
_HOME_TITLE_MAX = 80
_PRACTICAL_MAX = 500
_BIO_MAX = 600


@router.get("/presentation", operation_id="getStudioPresentation")
async def get_studio_presentation(
    session: Annotated[AsyncSession, Depends(get_session)],
) -> dict[str, Any]:
    """Return the published presentation only; drafts never reach visitors."""
    loaded = await load_presentation(session, "published")
    if loaded is None:
        raise HTTPException(status_code=404, detail="Presentation not published")
    return presentation_response(*loaded)


@router.get("/teachers", operation_id="listPublicTeacherProfiles")
async def list_public_teacher_profiles(
    session: Annotated[AsyncSession, Depends(get_session)],
    teacher_directory: Annotated[IdentityDirectory, Depends(get_identity_directory)],
) -> dict[str, list[dict[str, Any]]]:
    """List published profiles of teachers Identity still lists as active (no contact data)."""
    profiles = await published_profiles(session)
    if not profiles:
        return {"items": []}
    studio_id = await session.scalar(select(Studio.id))
    if studio_id is None:
        raise HTTPException(status_code=503, detail="Teacher information is unavailable")
    try:
        names = await teacher_directory.get_active_teacher_names(
            studio_id, {profile.teacher_user_id for profile in profiles}
        )
    except IdentityDirectoryUnavailable as error:
        logger.warning("Public teacher profiles are unavailable", exc_info=error)
        raise HTTPException(
            status_code=503, detail="Teacher information is temporarily unavailable"
        ) from error
    photos = await media_by_id(
        session, {p.photo_media_id for p in profiles if p.photo_media_id is not None}
    )
    visible = sorted(
        (p for p in profiles if p.teacher_user_id in names),
        key=lambda p: (names[p.teacher_user_id].casefold(), str(p.teacher_user_id)),
    )
    return {
        "items": [
            teacher_profile_response(
                profile,
                names[profile.teacher_user_id],
                photos.get(profile.photo_media_id) if profile.photo_media_id else None,
            )
            for profile in visible
        ]
    }


# ---------------------------------------------------------------------------------------------
# Owner administration (FR-029)


class LocalizedInput(BaseModel):
    """A partial Localized text: only the languages present are changed."""

    model_config = ConfigDict(extra="forbid")

    fr: str | None = None
    en: str | None = None


class PracticalInfoInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    address: Annotated[str | None, Field(max_length=_PRACTICAL_MAX)] = None
    phone: Annotated[str | None, Field(max_length=_PRACTICAL_MAX)] = None
    email: Annotated[str | None, Field(max_length=_PRACTICAL_MAX)] = None
    directions: LocalizedInput | None = None
    openingNotes: LocalizedInput | None = None  # noqa: N815


class PresentationInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    tagline: LocalizedInput | None = None
    introduction: LocalizedInput | None = None
    homeTitle: str | None = None  # noqa: N815
    homeTitleEn: str | None = None  # noqa: N815
    heroMediaId: UUID | None = None  # noqa: N815
    practicalInfo: PracticalInfoInput | None = None  # noqa: N815


class TeacherProfileInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    bio: Annotated[str | None, Field(max_length=_BIO_MAX)] = None
    bioEn: Annotated[str | None, Field(max_length=_BIO_MAX)] = None  # noqa: N815
    photoMediaId: UUID | None = None  # noqa: N815
    published: bool | None = None


def _invalid(code: str, field: str, detail: str) -> PlanningProblem:
    return PlanningProblem(422, code, field, detail)


def _text(value: str | None, *, limit: int, minimum: int, code: str, field: str) -> str | None:
    """Trim a value; an empty value is ``None`` and is refused when ``minimum`` > 0."""
    cleaned = (value or "").strip()
    if len(cleaned) < minimum or len(cleaned) > limit:
        raise _invalid(code, field, f"{field} must be {minimum or 0}-{limit} characters")
    return cleaned or None


async def _draft(session: AsyncSession) -> StudioPresentation:
    draft = await session.scalar(
        select(StudioPresentation).where(StudioPresentation.state == "draft")
    )
    if draft is None:
        raise HTTPException(404, "Presentation draft not found")
    return draft


async def _existing_media(session: AsyncSession, media_id: UUID, code: str, field: str) -> None:
    if await session.get(MediaAsset, media_id) is None:
        raise _invalid(code, field, "The image does not exist")


def _apply_practical_info(info: dict[str, Any], patch: PracticalInfoInput) -> dict[str, Any]:
    merged = dict(info)
    changes = patch.model_dump(exclude_unset=True)
    for key in ("address", "phone", "email"):
        if key in changes:
            value = _text(
                changes[key],
                limit=_PRACTICAL_MAX,
                minimum=0,
                code="presentation.practical_info_invalid",
                field=f"practicalInfo.{key}",
            )
            if value is not None and key == "email" and "@" not in value:
                raise _invalid(
                    "presentation.practical_info_invalid", "practicalInfo.email", "Invalid email"
                )
            merged[key] = value
    for key, stored in (("directions", "directions"), ("openingNotes", "opening_notes")):
        for language, suffix in (("fr", ""), ("en", "_en")):
            texts = changes.get(key) or {}
            if language in texts:
                merged[stored + suffix] = _text(
                    texts[language],
                    limit=_PRACTICAL_MAX,
                    minimum=0,
                    code="presentation.practical_info_invalid",
                    field=f"practicalInfo.{key}",
                )
    return {k: v for k, v in merged.items() if v is not None}


async def _admin_response(session: AsyncSession, row: StudioPresentation) -> dict[str, Any]:
    hero = await session.get(MediaAsset, row.hero_media_id) if row.hero_media_id else None
    return presentation_response(row, hero)


@router.get("/admin/presentation", operation_id="getDraftPresentation", tags=["Content"])
async def get_draft_presentation(
    principal: Owner, session: Session, response: Response
) -> dict[str, Any]:
    """The draft presentation for editing and preview (owner only)."""
    del principal
    draft = await _draft(session)
    response.headers["ETag"] = f'"{draft.version}"'
    return await _admin_response(session, draft)


@router.put("/admin/presentation", operation_id="saveDraftPresentation", tags=["Content"])
async def save_draft_presentation(
    body: PresentationInput,
    principal: Owner,
    session: Session,
    if_match: IfMatch,
    response: Response,
    directory: Annotated[IdentityDirectory, Depends(get_identity_directory)],
) -> dict[str, Any]:
    """Apply the given fields to the draft; visitors keep seeing the published row.

    A stale ``If-Match`` gives 412 ``content_version_conflict`` (FR-029). The introduction
    uses the strict rich-text allowlist, its images are checked, and its references rewritten.
    """
    await authorize(
        session, principal, own_action=Action.MANAGE_STUDIO, owner_action=Action.MANAGE_STUDIO
    )
    changes = body.model_dump(exclude_unset=True)
    if not changes:
        raise _invalid("presentation.empty", "body", "Nothing to save")
    draft = await _draft(session)
    await version_conflict(
        session,
        directory,
        "presentation",
        draft.version,
        if_match,
        draft.updated_at,
        draft.updated_by_user_id,
    )

    tagline = changes.get("tagline") or {}
    if "fr" in tagline:
        draft.tagline = (
            _text(
                tagline["fr"],
                limit=_TAGLINE_MAX,
                minimum=1,
                code="presentation.tagline_invalid",
                field="tagline",
            )
            or ""
        )
    if "en" in tagline:
        draft.tagline_en = _text(
            tagline["en"],
            limit=_TAGLINE_MAX,
            minimum=0,
            code="presentation.tagline_invalid",
            field="tagline",
        )
    introduction = changes.get("introduction") or {}
    try:
        introduction = {
            language: sanitize(introduction[language] or "", "introduction")
            for language in ("fr", "en")
            if language in introduction
        }
    except ContentError as error:
        raise content_problem(error) from None
    if "fr" in introduction:
        draft.introduction = (
            _text(
                introduction["fr"],
                limit=_INTRODUCTION_MAX,
                minimum=1,
                code="presentation.introduction_invalid",
                field="introduction",
            )
            or ""
        )
    if "en" in introduction:
        draft.introduction_en = _text(
            introduction["en"],
            limit=_INTRODUCTION_MAX,
            minimum=0,
            code="presentation.introduction_invalid",
            field="introduction",
        )
    for key, column in (("homeTitle", "home_title"), ("homeTitleEn", "home_title_en")):
        if key in changes:
            setattr(
                draft,
                column,
                _text(
                    changes[key],
                    limit=_HOME_TITLE_MAX,
                    minimum=0,
                    code="presentation.home_title_invalid",
                    field=key,
                ),
            )
    if "heroMediaId" in changes:
        if changes["heroMediaId"] is not None:
            await _existing_media(
                session, changes["heroMediaId"], "presentation.hero_unknown", "heroMediaId"
            )
        draft.hero_media_id = changes["heroMediaId"]
    if body.practicalInfo is not None:
        draft.practical_info = _apply_practical_info(draft.practical_info or {}, body.practicalInfo)
    try:
        await check_submitted_media(
            session,
            principal.user_id,
            True,
            {
                "introduction": introduction.get("fr"),
                "introductionEn": introduction.get("en"),
            },
        )
    except ContentError as error:
        raise content_problem(error) from None
    await replace_media_references(
        session,
        "presentation",
        draft.id,
        "draft",
        await stored_media_ids(session, [draft.introduction, draft.introduction_en]),
    )
    draft.version += 1
    draft.updated_by_user_id = principal.user_id
    await session.commit()
    response.headers["ETag"] = f'"{draft.version}"'
    return await _admin_response(session, draft)


@router.post("/admin/presentation/publish", operation_id="publishPresentation", tags=["Content"])
async def publish_presentation(
    principal: Owner, session: Session, response: Response
) -> dict[str, Any]:
    """Copy the draft over the published row in one transaction (owner only)."""
    await authorize(
        session, principal, own_action=Action.MANAGE_STUDIO, owner_action=Action.MANAGE_STUDIO
    )
    draft = await _draft(session)
    if draft.hero_media_id is not None:
        hero = await session.get(MediaAsset, draft.hero_media_id)
        if hero is None or not (hero.alt_text or "").strip():
            raise _invalid(
                "presentation.hero_alt_required",
                "heroMediaId",
                "The hero image needs French alternative text before publishing",
            )
    published = await session.scalar(
        select(StudioPresentation).where(StudioPresentation.state == "published")
    )
    if published is None:
        published = StudioPresentation(state="published")
        session.add(published)
    published.tagline = draft.tagline
    published.tagline_en = draft.tagline_en
    published.introduction = draft.introduction
    published.introduction_en = draft.introduction_en
    published.home_title = draft.home_title
    published.home_title_en = draft.home_title_en
    published.hero_media_id = draft.hero_media_id
    published.practical_info = dict(draft.practical_info or {})
    published.version = draft.version
    published.updated_by_user_id = principal.user_id
    await session.flush()
    await replace_media_references(
        session,
        "presentation",
        published.id,
        "published",
        await stored_media_ids(session, [published.introduction, published.introduction_en]),
    )
    await session.commit()
    logger.info("presentation.published", extra={"event": "presentation.published"})
    response.headers["ETag"] = f'"{published.version}"'
    return await _admin_response(session, published)


@router.get(
    "/admin/teachers/{teacher_id}/profile",
    operation_id="getTeacherProfileAdmin",
    tags=["Content"],
)
async def get_teacher_profile_admin(
    teacher_id: UUID,
    principal: Teacher,
    session: Session,
) -> dict[str, Any]:
    """Read a profile, published or not. Owner: any; professor: only their own."""
    await authorize(
        session,
        principal,
        own_action=Action.MANAGE_OWN_CONTENT,
        owner_action=Action.MANAGE_STUDIO,
        author_user_id=teacher_id,
    )
    profile = await session.get(TeacherProfile, teacher_id)
    if profile is None:
        raise HTTPException(404, "Teacher profile not found")
    photo = (
        await session.get(MediaAsset, profile.photo_media_id) if profile.photo_media_id else None
    )
    return {
        "teacherId": str(profile.teacher_user_id),
        "bio": localized(profile.bio, profile.bio_en),
        "photo": media_response(photo),
        "published": profile.published,
        "updatedAt": profile.updated_at.isoformat() if profile.updated_at else None,
    }


@router.put(
    "/admin/teachers/{teacher_id}/profile",
    operation_id="saveTeacherProfile",
    tags=["Content"],
)
async def save_teacher_profile(
    teacher_id: UUID,
    body: TeacherProfileInput,
    principal: Teacher,
    session: Session,
    teacher_directory: Annotated[IdentityDirectory, Depends(get_identity_directory)],
    response: Response,
    if_match: Annotated[str | None, Header(alias="If-Match")] = None,
) -> dict[str, Any]:
    """The owner edits any profile; a professor only their own.

    ``If-Match`` is optional (FR-029: this operation never checked versions); when sent, a
    stale one gives 412 ``content_version_conflict``. The save bumps the version and returns
    it as ``ETag``. Bios use the strict rich-text allowlist and their images are checked.
    """
    await authorize(
        session,
        principal,
        own_action=Action.MANAGE_OWN_CONTENT,
        owner_action=Action.MANAGE_STUDIO,
        author_user_id=teacher_id,
    )
    changes = body.model_dump(exclude_unset=True)
    if changes.get("photoMediaId") is not None:
        await _existing_media(
            session, changes["photoMediaId"], "profile.photo_unknown", "photoMediaId"
        )
    try:
        names = await teacher_directory.get_active_teacher_names(
            await studio_id(session), {teacher_id}
        )
    except IdentityDirectoryUnavailable as error:
        logger.warning("Teacher profile save is unavailable", exc_info=error)
        raise HTTPException(503, "Teacher information is temporarily unavailable") from error
    if teacher_id not in names:
        raise HTTPException(404, "Teacher not found")

    profile = await session.get(TeacherProfile, teacher_id)
    if profile is None:
        profile = TeacherProfile(teacher_user_id=teacher_id, bio="", published=False, version=0)
        session.add(profile)
    elif if_match is not None:
        await version_conflict(
            session,
            teacher_directory,
            "teacher_bio",
            profile.version,
            if_match,
            profile.updated_at,
            profile.updated_by_user_id or principal.user_id,
        )
    try:
        bios = {
            field: sanitize(changes[key] or "", field)
            for key, field in (("bio", "bio"), ("bioEn", "bioEn"))
            if key in changes
        }
        await check_submitted_media(session, principal.user_id, is_owner(principal), dict(bios))
    except ContentError as error:
        raise content_problem(error) from None
    if "bio" in bios:
        profile.bio = bios["bio"].strip()
    if "bioEn" in bios:
        profile.bio_en = bios["bioEn"].strip() or None
    if "photoMediaId" in changes:
        profile.photo_media_id = changes["photoMediaId"]
    if changes.get("published") is not None:
        profile.published = changes["published"]
    profile.version = (profile.version or 0) + 1
    profile.updated_by_user_id = principal.user_id
    await session.flush()
    kept = await stored_media_ids(session, [profile.bio, profile.bio_en])
    await replace_media_references(
        session, "teacher_bio", teacher_id, "published", kept if profile.published else []
    )
    await replace_media_references(
        session, "teacher_bio", teacher_id, "draft", [] if profile.published else kept
    )
    await session.commit()
    await session.refresh(profile)
    response.headers["ETag"] = f'"{profile.version}"'
    photo = (
        await session.get(MediaAsset, profile.photo_media_id) if profile.photo_media_id else None
    )
    return teacher_profile_response(profile, names[teacher_id], photo, include_published=True)
