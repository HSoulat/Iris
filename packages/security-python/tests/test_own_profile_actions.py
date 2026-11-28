"""Feature 011 (R6): MANAGE_OWN_PROFILE and CHANGE_OWN_EMAIL policy actions."""

from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from iris_security.authorization import Action, Principal, ResourceScope, Role, is_authorized

NOW = datetime(2026, 11, 1, 12, 0, tzinfo=UTC)
STUDIO = uuid4()
USER = uuid4()
OWN = ResourceScope(studio_id=STUDIO, owner_user_id=USER)
OTHER = ResourceScope(studio_id=STUDIO, owner_user_id=uuid4())


def _p(role: Role, **kw: object) -> Principal:
    base: dict[str, object] = {
        "user_id": USER,
        "roles": frozenset({role}),
        "studio_id": STUDIO,
        "active": True,
    }
    base.update(kw)
    return Principal(**base)  # type: ignore[arg-type]


@pytest.mark.parametrize("role", list(Role))
def test_manage_own_profile_allowed_own_with_mfa_for_staff(role: Role) -> None:
    p = _p(role, mfa_authenticated_at=NOW - timedelta(minutes=1))
    assert is_authorized(p, Action.MANAGE_OWN_PROFILE, OWN, NOW)


def test_manage_own_profile_student_needs_no_mfa() -> None:
    assert is_authorized(_p(Role.STUDENT), Action.MANAGE_OWN_PROFILE, OWN, NOW)


@pytest.mark.parametrize("role", list(Role))
def test_manage_own_profile_denies_other_user(role: Role) -> None:
    p = _p(role, mfa_authenticated_at=NOW - timedelta(minutes=1))
    assert not is_authorized(p, Action.MANAGE_OWN_PROFILE, OTHER, NOW)


@pytest.mark.parametrize("role", [Role.PROFESSOR, Role.OWNER])
def test_manage_own_profile_staff_without_recent_mfa_denied(role: Role) -> None:
    assert not is_authorized(_p(role), Action.MANAGE_OWN_PROFILE, OWN, NOW)
    stale = _p(role, mfa_authenticated_at=NOW - timedelta(minutes=16))
    assert not is_authorized(stale, Action.MANAGE_OWN_PROFILE, OWN, NOW)


def test_manage_own_profile_denies_inactive_and_anonymous() -> None:
    assert not is_authorized(_p(Role.STUDENT, active=False), Action.MANAGE_OWN_PROFILE, OWN, NOW)
    assert not is_authorized(None, Action.MANAGE_OWN_PROFILE, OWN, NOW)


def test_change_email_student_recent_sign_in_allowed() -> None:
    p = _p(Role.STUDENT, authenticated_at=NOW - timedelta(minutes=14))
    assert is_authorized(p, Action.CHANGE_OWN_EMAIL, OWN, NOW)


def test_change_email_student_old_or_missing_sign_in_denied() -> None:
    old = _p(Role.STUDENT, authenticated_at=NOW - timedelta(minutes=15))
    assert not is_authorized(old, Action.CHANGE_OWN_EMAIL, OWN, NOW)
    assert not is_authorized(_p(Role.STUDENT), Action.CHANGE_OWN_EMAIL, OWN, NOW)
    future = _p(Role.STUDENT, authenticated_at=NOW + timedelta(minutes=5))
    assert not is_authorized(future, Action.CHANGE_OWN_EMAIL, OWN, NOW)


def test_change_email_naive_timestamp_treated_as_utc() -> None:
    p = _p(Role.STUDENT, authenticated_at=(NOW - timedelta(minutes=1)).replace(tzinfo=None))
    assert is_authorized(p, Action.CHANGE_OWN_EMAIL, OWN, NOW)


def test_change_email_denies_other_user() -> None:
    p = _p(Role.STUDENT, authenticated_at=NOW)
    assert not is_authorized(p, Action.CHANGE_OWN_EMAIL, OTHER, NOW)


@pytest.mark.parametrize("role", [Role.PROFESSOR, Role.OWNER])
def test_change_email_staff_needs_recent_mfa_and_recent_sign_in(role: Role) -> None:
    recent = NOW - timedelta(minutes=1)
    assert is_authorized(
        _p(role, authenticated_at=recent, mfa_authenticated_at=recent),
        Action.CHANGE_OWN_EMAIL,
        OWN,
        NOW,
    )
    assert not is_authorized(_p(role, authenticated_at=recent), Action.CHANGE_OWN_EMAIL, OWN, NOW)
    assert not is_authorized(
        _p(role, mfa_authenticated_at=recent), Action.CHANGE_OWN_EMAIL, OWN, NOW
    )
    assert not is_authorized(
        _p(role, authenticated_at=NOW - timedelta(minutes=20), mfa_authenticated_at=recent),
        Action.CHANGE_OWN_EMAIL,
        OWN,
        NOW,
    )
