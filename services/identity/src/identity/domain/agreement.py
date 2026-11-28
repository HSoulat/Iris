"""The end-user agreement (FR-063): sanitised rich text, one draft, immutable published versions.

Terms of use and the privacy notice are kept in French and English. The owner edits a single
draft (optimistic concurrency by ETag) and publishes it as the next version only when all four
texts are present. A student must accept again whenever the latest published version is newer
than their latest acceptance; owners and professors are never asked.
"""

from __future__ import annotations

import hashlib
from dataclasses import dataclass
from datetime import UTC, datetime
from uuid import UUID

import bleach
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from identity.models.agreement import AgreementAcceptance, AgreementVersion

# The same allowlist as studio's page content (domain/content_admin.py).
ALLOWED_TAGS = frozenset({"a", "blockquote", "br", "em", "li", "ol", "p", "strong", "ul"})
ALLOWED_ATTRIBUTES = {"a": ["href", "title"]}
TEXT_FIELDS = ("terms_fr", "terms_en", "privacy_fr", "privacy_en")


class AgreementError(Exception):
    """A rule rejected the request; ``status_code`` maps it to the API."""

    def __init__(self, detail: str, status_code: int, code: str) -> None:
        super().__init__(detail)
        self.detail = detail
        self.status_code = status_code
        self.code = code


def sanitize(text: str) -> str:
    """Keep only the allowlisted rich-text subset; scripts, handlers, and unsafe links go."""
    return bleach.clean(
        text,
        tags=ALLOWED_TAGS,
        attributes=ALLOWED_ATTRIBUTES,
        protocols={"http", "https", "mailto"},
        strip=True,
    ).strip()


@dataclass(frozen=True, slots=True)
class DraftTexts:
    """Replacement texts for a draft; ``None`` leaves a field alone, ``""`` clears it."""

    terms_fr: str | None = None
    terms_en: str | None = None
    privacy_fr: str | None = None
    privacy_en: str | None = None


def etag(version: AgreementVersion) -> str:
    """The draft's concurrency token: changes whenever any text changes."""
    digest = hashlib.sha256(
        "\x1f".join(
            [str(version.version), *(getattr(version, f) or "" for f in TEXT_FIELDS)]
        ).encode()
    ).hexdigest()[:20]
    return f'"{digest}"'


def to_response(version: AgreementVersion) -> dict[str, object]:
    """The `AgreementVersion` contract body."""
    published_at = version.published_at
    if published_at is not None:
        aware = published_at.replace(tzinfo=UTC) if published_at.tzinfo is None else published_at
        published_at = aware.astimezone(UTC)
    return {
        "version": version.version,
        "state": version.state,
        "terms": {"fr": version.terms_fr or "", "en": version.terms_en},
        "privacy": {"fr": version.privacy_fr or "", "en": version.privacy_en},
        "publishedAt": published_at.isoformat().replace("+00:00", "Z") if published_at else None,
    }


async def latest_published(session: AsyncSession) -> AgreementVersion | None:
    return await session.scalar(
        select(AgreementVersion)
        .where(AgreementVersion.state == "published")
        .order_by(AgreementVersion.version.desc())
        .limit(1)
    )


async def get_or_create_draft(session: AsyncSession) -> AgreementVersion:
    """The single draft, created from the latest published texts when absent."""
    draft = await session.scalar(select(AgreementVersion).where(AgreementVersion.state == "draft"))
    if draft is not None:
        return draft
    latest = await latest_published(session)
    highest = await session.scalar(select(func.max(AgreementVersion.version)))
    draft = AgreementVersion(
        version=(highest or 0) + 1,
        state="draft",
        **{field: getattr(latest, field) if latest else None for field in TEXT_FIELDS},
    )
    session.add(draft)
    await session.flush()
    return draft


def _matches(if_match: str, current: str) -> bool:
    return if_match.strip().removeprefix("W/") == current


async def save_draft(
    session: AsyncSession, texts: DraftTexts, *, if_match: str
) -> AgreementVersion:
    """Apply sanitised texts to the draft when ``if_match`` names its current state."""
    draft = await get_or_create_draft(session)
    if not _matches(if_match, etag(draft)):
        raise AgreementError("The draft changed since it was loaded", 412, "agreement.draft_stale")
    for field in TEXT_FIELDS:
        value = getattr(texts, field)
        if value is not None:
            setattr(draft, field, sanitize(value))
    await session.flush()
    return draft


async def publish(
    session: AsyncSession, *, published_by: UUID, now: datetime | None = None
) -> AgreementVersion:
    """Publish the draft as an immutable version; all four texts must be non-empty."""
    draft = await session.scalar(select(AgreementVersion).where(AgreementVersion.state == "draft"))
    if draft is None:
        raise AgreementError("There is no draft to publish", 422, "agreement.draft_missing")
    missing = [field for field in TEXT_FIELDS if not (getattr(draft, field) or "").strip()]
    if missing:
        raise AgreementError(
            "All four texts (terms and privacy, French and English) are required",
            422,
            "agreement.texts_missing",
        )
    draft.state = "published"
    draft.published_at = now or datetime.now(UTC)
    draft.published_by_user_id = published_by
    await session.flush()
    return draft


async def acceptance_required(session: AsyncSession, user_id: UUID) -> bool:
    """True when a published version is newer than the user's latest acceptance."""
    latest = await session.scalar(
        select(func.max(AgreementVersion.version)).where(AgreementVersion.state == "published")
    )
    if latest is None:
        return False
    accepted = await session.scalar(
        select(func.max(AgreementAcceptance.agreement_version)).where(
            AgreementAcceptance.user_id == user_id
        )
    )
    return accepted is None or accepted < latest


async def accept(
    session: AsyncSession, user_id: UUID, version: int, now: datetime | None = None
) -> bool:
    """Record a person's acceptance of the latest version; return False if already recorded."""
    latest = await latest_published(session)
    if latest is None or version != latest.version:
        raise AgreementError(
            "Only the latest published version can be accepted", 409, "agreement.not_latest"
        )
    if await session.get(AgreementAcceptance, (user_id, version)) is not None:
        return False
    session.add(
        AgreementAcceptance(
            user_id=user_id,
            agreement_version=version,
            accepted_at=now or datetime.now(UTC),
            method="person",
        )
    )
    await session.flush()
    return True
