"""Student profile provisioning and authoritative current-access status."""

from __future__ import annotations

import hmac
from dataclasses import dataclass
from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from identity.auth.web_sessions import is_session_active, touch_session
from identity.domain.agreement import acceptance_required
from identity.models.accounts import (
    ApplicationSession,
    RoleAssignment,
    User,
    split_display_name,
)

PRIVILEGED_ROLES = frozenset({"owner", "professor"})
_MAX_EMAIL_LENGTH = 320
_MAX_NAME_LENGTH = 160


class AccountDisabled(Exception):
    """The OIDC identity maps to a disabled Iris account."""


class EmailInUse(Exception):
    """Another Iris account already owns the normalized email address."""


@dataclass(frozen=True, slots=True)
class AccessStatus:
    """Current account, role, and MFA state for a single request."""

    active: bool
    user_id: UUID | None = None
    roles: tuple[str, ...] = ()
    mfa_authenticated_at: datetime | None = None
    agreement_acceptance_required: bool = False
    # Sign-in time of the backing session (``issued_at``); not part of the internal status
    # contract. Bearer requests replace it with the token's ``auth_time`` claim.
    authenticated_at: datetime | None = None

    def as_response(self) -> dict[str, object]:
        """Serialize for the internal authorization-status contract."""
        return {
            "active": self.active,
            "userId": str(self.user_id) if self.user_id else None,
            "roles": list(self.roles),
            "mfaAuthenticatedAt": _iso(self.mfa_authenticated_at),
            "agreementAcceptanceRequired": self.agreement_acceptance_required,
        }


def normalize_email(email: str) -> str:
    """Return the canonical email used for uniqueness and invitation matching."""
    normalized = email.strip().lower()
    if "@" not in normalized or len(normalized) > _MAX_EMAIL_LENGTH:
        raise ValueError("A valid email address is required")
    return normalized


async def _token_predates_email_change(
    session: AsyncSession, user_id: UUID, token_issued_at: datetime | None
) -> bool:
    """True when a confirmed email change is newer than the token (or the token has no age)."""
    from identity.domain.email_change import confirmed_since

    confirmed = await confirmed_since(session, user_id)
    if confirmed is None:
        return False
    return token_issued_at is None or _aware(token_issued_at) < confirmed


async def upsert_student(
    session: AsyncSession,
    *,
    identity_subject: str,
    email: str,
    display_name: str,
    studio_id: UUID,
    given_name: str | None = None,
    family_name: str | None = None,
    token_issued_at: datetime | None = None,
    now: datetime | None = None,
) -> User:
    """Create or refresh the profile keyed by OIDC subject and grant the student role once.

    Names are set only on creation (feature 011, research R2): from the ``given_name`` and
    ``family_name`` claims, else ``display_name`` split as in R3. Existing users keep their
    names; only the email is synced, except from a token issued before the person's latest
    confirmed email change (``token_issued_at``; its address is out of date and would revert
    the change).
    """
    current_time = now or datetime.now(UTC)
    subject = identity_subject.strip()
    if not subject or len(subject) > 255:
        raise ValueError("Identity subject is invalid")
    normalized_email = normalize_email(email)
    name = (display_name or "").strip()[:_MAX_NAME_LENGTH] or normalized_email.split("@")[0]

    user = await session.scalar(select(User).where(User.identity_subject == subject))
    stale_email = user is not None and await _token_predates_email_change(
        session, user.id, token_issued_at
    )
    email_owner = await session.scalar(select(User).where(User.email == normalized_email))
    if not stale_email and email_owner is not None and (user is None or email_owner.id != user.id):
        raise EmailInUse("Email belongs to another account")
    if user is None:
        given = (given_name or "").strip()
        family = (family_name or "").strip()
        if given or family:
            full = f"{given} {family}".strip()[:_MAX_NAME_LENGTH]
            given, family = given[:80], family[:80]
        else:
            given, family = split_display_name(name)
            full = name
        user = User(
            identity_subject=subject,
            email=normalized_email,
            display_name=full,
            given_name=given,
            family_name=family,
        )
        session.add(user)
        await session.flush()
    else:
        if user.status != "active":
            raise AccountDisabled("Account is disabled")
        if not stale_email:
            user.email = normalized_email

    has_student_role = await session.scalar(
        select(RoleAssignment.id).where(
            RoleAssignment.user_id == user.id,
            RoleAssignment.role == "student",
            RoleAssignment.studio_id == studio_id,
            RoleAssignment.status == "active",
        )
    )
    if has_student_role is None:
        session.add(
            RoleAssignment(
                user_id=user.id,
                role="student",
                studio_id=studio_id,
                status="active",
                granted_at=current_time,
            )
        )
    await session.flush()
    return user


async def active_roles(session: AsyncSession, user_id: UUID, studio_id: UUID) -> tuple[str, ...]:
    """Return active studio roles in a stable order."""
    roles = await session.scalars(
        select(RoleAssignment.role).where(
            RoleAssignment.user_id == user_id,
            RoleAssignment.studio_id == studio_id,
            RoleAssignment.status == "active",
        )
    )
    return tuple(sorted(set(roles)))


async def bearer_status(
    session: AsyncSession,
    *,
    identity_subject: str,
    provider_session_id: str | None,
    studio_id: UUID,
    now: datetime | None = None,
) -> AccessStatus:
    """Check a verified bearer subject; privileged roles require a live, non-idle session."""
    current_time = now or datetime.now(UTC)
    user = await session.scalar(select(User).where(User.identity_subject == identity_subject))
    if user is None or user.status != "active":
        return AccessStatus(active=False)
    app_session = None
    if provider_session_id:
        app_session = await session.scalar(
            select(ApplicationSession).where(
                ApplicationSession.user_id == user.id,
                ApplicationSession.provider_session_id == provider_session_id,
            )
        )
        if app_session is not None and app_session.revoked_at is not None:
            return AccessStatus(active=False)
    return await _status_for(session, user, app_session, studio_id, current_time)


async def cookie_status(
    session: AsyncSession,
    *,
    credential_digest: str,
    csrf_token_digest: str | None,
    require_csrf: bool,
    studio_id: UUID,
    now: datetime | None = None,
) -> AccessStatus:
    """Check a browser session by credential digest and enforce CSRF for unsafe methods."""
    current_time = now or datetime.now(UTC)
    app_session = await session.scalar(
        select(ApplicationSession).where(
            ApplicationSession.credential_digest == credential_digest,
            ApplicationSession.session_type == "web",
        )
    )
    if app_session is None or not is_session_active(app_session, current_time, privileged=False):
        return AccessStatus(active=False)
    if require_csrf and not _digest_matches(app_session.csrf_secret_digest, csrf_token_digest):
        return AccessStatus(active=False)
    user = await session.get(User, app_session.user_id)
    if user is None or user.status != "active":
        return AccessStatus(active=False)
    return await _status_for(session, user, app_session, studio_id, current_time)


async def _status_for(
    session: AsyncSession,
    user: User,
    app_session: ApplicationSession | None,
    studio_id: UUID,
    now: datetime,
) -> AccessStatus:
    roles = await active_roles(session, user.id, studio_id)
    # Only a student owes the agreement; anyone holding an owner or professor role never does.
    owes_agreement = not PRIVILEGED_ROLES.intersection(roles) and await acceptance_required(
        session, user.id
    )
    privileged_ok = app_session is not None and is_session_active(app_session, now, privileged=True)
    if not privileged_ok:
        roles = tuple(role for role in roles if role not in PRIVILEGED_ROLES)
    if app_session is not None and is_session_active(app_session, now, privileged=False):
        touch_session(app_session, now)
    return AccessStatus(
        active=True,
        user_id=user.id,
        roles=roles,
        mfa_authenticated_at=app_session.mfa_authenticated_at if privileged_ok else None,
        agreement_acceptance_required=owes_agreement,
        authenticated_at=_aware(app_session.issued_at) if app_session is not None else None,
    )


def _aware(value: datetime) -> datetime:
    return value if value.tzinfo is not None else value.replace(tzinfo=UTC)


def _digest_matches(persisted: str | None, submitted_digest: str | None) -> bool:
    # Resource services forward only the CSRF digest, so compare digests directly.
    if not persisted or not submitted_digest:
        return False
    return hmac.compare_digest(persisted, submitted_digest)


def _iso(value: datetime | None) -> str | None:
    if value is None:
        return None
    aware = value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)
    return aware.isoformat().replace("+00:00", "Z")
