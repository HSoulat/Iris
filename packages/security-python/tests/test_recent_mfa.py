"""Feature 014 (R4/R5): recent-MFA denial code and the optional second factor."""

from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from iris_security.authorization import (
    RECENT_MFA_REQUIRED_CODE,
    Action,
    Principal,
    ResourceScope,
    Role,
    denial_code,
    is_authorized,
)

NOW = datetime(2026, 11, 1, 12, 0, tzinfo=UTC)
STUDIO = uuid4()
USER = uuid4()
SCOPE = ResourceScope(studio_id=STUDIO)


def _owner(mfa_age: timedelta | None) -> Principal:
    return Principal(
        user_id=USER,
        roles=frozenset({Role.OWNER}),
        studio_id=STUDIO,
        active=True,
        mfa_authenticated_at=None if mfa_age is None else NOW - mfa_age,
    )


@pytest.fixture(autouse=True)
def _clean_env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("IRIS_MFA_OPTIONAL", raising=False)
    monkeypatch.setenv("IRIS_ENV", "production")


def test_code_value() -> None:
    assert RECENT_MFA_REQUIRED_CODE == "auth.recent_mfa_required"


@pytest.mark.parametrize("age", [None, timedelta(minutes=15), timedelta(hours=2)])
def test_denied_without_recent_mfa_carries_code(age: timedelta | None) -> None:
    p = _owner(age)
    assert not is_authorized(p, Action.MANAGE_STUDIO, SCOPE, NOW)
    assert denial_code(p, Action.MANAGE_STUDIO, SCOPE, NOW) == "auth.recent_mfa_required"


def test_allowed_within_fifteen_minutes() -> None:
    p = _owner(timedelta(minutes=14))
    assert is_authorized(p, Action.MANAGE_STUDIO, SCOPE, NOW)
    assert denial_code(p, Action.MANAGE_STUDIO, SCOPE, NOW) is None


def test_other_denials_carry_no_code() -> None:
    other = ResourceScope(studio_id=uuid4())
    assert denial_code(_owner(None), Action.MANAGE_STUDIO, other, NOW) is None
    assert denial_code(None, Action.MANAGE_STUDIO, SCOPE, NOW) is None


@pytest.mark.parametrize("env", ["development", "test"])
def test_allowed_when_optional_in_development_or_test(
    monkeypatch: pytest.MonkeyPatch, env: str
) -> None:
    monkeypatch.setenv("IRIS_ENV", env)
    monkeypatch.setenv("IRIS_MFA_OPTIONAL", "true")
    p = _owner(None)
    assert is_authorized(p, Action.MANAGE_STUDIO, SCOPE, NOW)
    assert denial_code(p, Action.MANAGE_STUDIO, SCOPE, NOW) is None


@pytest.mark.parametrize("env", ["staging", "production"])
def test_still_denied_when_switch_on_in_staging_or_production(
    monkeypatch: pytest.MonkeyPatch, env: str
) -> None:
    monkeypatch.setenv("IRIS_ENV", env)
    monkeypatch.setenv("IRIS_MFA_OPTIONAL", "true")
    p = _owner(None)
    assert not is_authorized(p, Action.MANAGE_STUDIO, SCOPE, NOW)
    assert denial_code(p, Action.MANAGE_STUDIO, SCOPE, NOW) == "auth.recent_mfa_required"
