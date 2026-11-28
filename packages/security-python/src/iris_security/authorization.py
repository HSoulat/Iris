"""Deny-by-default Iris role and resource-scope authorization policies."""

from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from enum import StrEnum
from uuid import UUID

from iris_security.environment import mfa_optional_effective

PRIVILEGED_REAUTH_WINDOW = timedelta(minutes=15)

# Stable problem code on a 403 that only a fresh second factor would have avoided.
RECENT_MFA_REQUIRED_CODE = "auth.recent_mfa_required"


class Role(StrEnum):
    """Application roles; values are never accepted without a trusted principal."""

    STUDENT = "student"
    PROFESSOR = "professor"
    OWNER = "owner"


class Action(StrEnum):
    """Explicit resource operations supported by the Iris permission matrix."""

    READ_PUBLISHED = "read_published"
    READ_OWN_PROFILE = "read_own_profile"
    MANAGE_OWN_DEVICE = "manage_own_device"
    MANAGE_OWN_BOOKING = "manage_own_booking"
    READ_OWN_PASS = "read_own_pass"
    READ_OWN_PAYMENT = "read_own_payment"
    READ_ASSIGNED_CLASS = "read_assigned_class"
    MANAGE_ASSIGNED_CLASS = "manage_assigned_class"
    READ_ASSIGNED_ROSTER = "read_assigned_roster"
    MANAGE_ASSIGNED_ATTENDANCE = "manage_assigned_attendance"
    MANAGE_OWN_CONTENT = "manage_own_content"
    MANAGE_STUDIO = "manage_studio"
    MANAGE_ALL_CONTENT = "manage_all_content"
    MANAGE_OFFERS = "manage_offers"
    MANAGE_TEACHER_INVITATIONS = "manage_teacher_invitations"
    READ_SECURITY_AUDIT = "read_security_audit"
    READ_ALL_ROSTERS = "read_all_rosters"
    MANAGE_ALL_CLASSES = "manage_all_classes"
    READ_OFFER_STATUS = "read_offer_status"
    MANAGE_OWN_PROFILE = "manage_own_profile"
    CHANGE_OWN_EMAIL = "change_own_email"


@dataclass(frozen=True, slots=True)
class Principal:
    """Server-established user identity and current authorization state."""

    user_id: UUID | None
    roles: frozenset[Role] = field(default_factory=frozenset)
    studio_id: UUID | None = None
    active: bool = False
    mfa_authenticated_at: datetime | None = None
    # Feature 011 (R6): when the user last signed in (token `auth_time` or session sign-in).
    authenticated_at: datetime | None = None
    # Feature 002 (FR-063): a student who has not accepted the latest end-user agreement.
    agreement_acceptance_required: bool = False


@dataclass(frozen=True, slots=True)
class ResourceScope:
    """Resource ownership and assignment facts loaded by the owning service."""

    studio_id: UUID | None = None
    owner_user_id: UUID | None = None
    author_user_id: UUID | None = None
    assigned_teacher_id: UUID | None = None
    published: bool = False


def is_authorized(
    principal: Principal | None,
    action: Action,
    resource: ResourceScope,
    now: datetime | None = None,
) -> bool:
    """Authorize only explicitly supported role, MFA, and resource-scope combinations."""
    return _evaluate(principal, action, resource, now, assume_mfa=False)


def denial_code(
    principal: Principal | None,
    action: Action,
    resource: ResourceScope,
    now: datetime | None = None,
) -> str | None:
    """Problem code for a denial, or None when allowed or denied for another reason.

    Returns ``auth.recent_mfa_required`` only when a fresh second factor is the sole thing
    missing, so the client can send the person through re-verification. Status and the rest
    of the 403 body stay as they were.
    """
    if principal is None or _has_recent_mfa(principal, now):
        return None
    if _evaluate(principal, action, resource, now, assume_mfa=False):
        return None
    if _evaluate(principal, action, resource, now, assume_mfa=True):
        return RECENT_MFA_REQUIRED_CODE
    return None


def _evaluate(
    principal: Principal | None,
    action: Action,
    resource: ResourceScope,
    now: datetime | None,
    *,
    assume_mfa: bool,
) -> bool:
    if action == Action.READ_PUBLISHED:
        return resource.published
    if principal is None or not principal.active or principal.user_id is None:
        return False

    if action in _OWN_PROFILE_ACTIONS:
        if resource.owner_user_id != principal.user_id:
            return False
        if action == Action.CHANGE_OWN_EMAIL and not _has_recent_sign_in(principal, now):
            return False
        if Role.STUDENT in principal.roles:
            return True
        return (
            bool(principal.roles & {Role.PROFESSOR, Role.OWNER})
            and (assume_mfa or _has_recent_mfa(principal, now))
            and _same_studio(principal, resource)
        )

    if Role.STUDENT in principal.roles and action in {
        Action.READ_OWN_PROFILE,
        Action.MANAGE_OWN_DEVICE,
        Action.MANAGE_OWN_BOOKING,
        Action.READ_OWN_PASS,
        Action.READ_OWN_PAYMENT,
    }:
        return resource.owner_user_id == principal.user_id

    if not (assume_mfa or _has_recent_mfa(principal, now)) or not _same_studio(principal, resource):
        return False

    if Role.PROFESSOR in principal.roles:
        if action in {
            Action.READ_ASSIGNED_CLASS,
            Action.MANAGE_ASSIGNED_CLASS,
            Action.READ_ASSIGNED_ROSTER,
            Action.MANAGE_ASSIGNED_ATTENDANCE,
        }:
            return resource.assigned_teacher_id == principal.user_id
        if action == Action.MANAGE_OWN_CONTENT:
            return resource.author_user_id == principal.user_id
        if action == Action.READ_OFFER_STATUS:
            return True

    if Role.OWNER in principal.roles:
        return action in {
            Action.MANAGE_STUDIO,
            Action.MANAGE_ALL_CONTENT,
            Action.MANAGE_OFFERS,
            Action.MANAGE_TEACHER_INVITATIONS,
            Action.READ_SECURITY_AUDIT,
            Action.READ_ALL_ROSTERS,
            Action.MANAGE_ALL_CLASSES,
            Action.READ_OFFER_STATUS,
        }
    return False


_OWN_PROFILE_ACTIONS = frozenset({Action.MANAGE_OWN_PROFILE, Action.CHANGE_OWN_EMAIL})


def _same_studio(principal: Principal, resource: ResourceScope) -> bool:
    return principal.studio_id is not None and principal.studio_id == resource.studio_id


def _has_recent_mfa(principal: Principal, now: datetime | None) -> bool:
    if mfa_optional_effective():
        return True
    if principal.mfa_authenticated_at is None:
        return False
    current_time = _utc(now or datetime.now(UTC))
    authenticated_at = _utc(principal.mfa_authenticated_at)
    return (
        authenticated_at <= current_time
        and authenticated_at + PRIVILEGED_REAUTH_WINDOW > current_time
    )


def _has_recent_sign_in(principal: Principal, now: datetime | None) -> bool:
    if principal.authenticated_at is None:
        return False
    current_time = _utc(now or datetime.now(UTC))
    signed_in_at = _utc(principal.authenticated_at)
    return signed_in_at <= current_time and signed_in_at + PRIVILEGED_REAUTH_WINDOW > current_time


def _utc(value: datetime) -> datetime:
    return value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)
