"""Secure browser-session credentials and lifecycle helpers."""

import hashlib
import secrets
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

from fastapi import Response

from identity.auth.csrf import csrf_token_digest
from identity.models.accounts import ApplicationSession

SESSION_COOKIE_NAME = "__Host-iris_session"
PRIVILEGED_IDLE_TIMEOUT = timedelta(minutes=15)


@dataclass(frozen=True, slots=True)
class SessionCredentials:
    """New session's one-time raw secrets and their persistence-safe digests."""

    session_id: UUID
    cookie_value: str
    cookie_digest: str
    csrf_token: str
    csrf_digest: str


def issue_session_credentials() -> SessionCredentials:
    """Generate independent high-entropy cookie and CSRF credentials."""
    cookie_value = secrets.token_urlsafe(32)
    csrf_token = secrets.token_urlsafe(32)
    return SessionCredentials(
        session_id=uuid4(),
        cookie_value=cookie_value,
        cookie_digest=credential_digest(cookie_value),
        csrf_token=csrf_token,
        csrf_digest=csrf_token_digest(csrf_token),
    )


def credential_digest(credential: str) -> str:
    """Hash a session credential before persistence or lookup."""
    return hashlib.sha256(credential.encode("utf-8")).hexdigest()


def set_session_cookie(response: Response, credential: str, max_age: int) -> None:
    """Set the host-only, secure, HttpOnly browser session cookie."""
    if max_age <= 0:
        raise ValueError("Session cookie max_age must be positive")
    response.set_cookie(
        key=SESSION_COOKIE_NAME,
        value=credential,
        max_age=max_age,
        path="/",
        secure=True,
        httponly=True,
        samesite="lax",
    )


def clear_session_cookie(response: Response) -> None:
    """Expire the host-only browser session cookie."""
    response.delete_cookie(
        key=SESSION_COOKIE_NAME,
        path="/",
        secure=True,
        httponly=True,
        samesite="lax",
    )


def is_session_active(
    session: ApplicationSession,
    now: datetime | None = None,
    *,
    privileged: bool,
) -> bool:
    """Check expiry, revocation, and the mandatory privileged idle timeout."""
    current_time = _utc(now or datetime.now(UTC))
    if session.revoked_at is not None or _utc(session.expires_at) <= current_time:
        return False
    if privileged and _utc(session.last_activity_at) + PRIVILEGED_IDLE_TIMEOUT <= current_time:
        return False
    return True


def touch_session(session: ApplicationSession, now: datetime | None = None) -> None:
    """Record validated activity for subsequent server-side idle checks."""
    session.last_activity_at = _utc(now or datetime.now(UTC))


def revoke_session(session: ApplicationSession, now: datetime | None = None) -> None:
    """Revoke a session idempotently without changing its historical timestamp."""
    if session.revoked_at is None:
        session.revoked_at = _utc(now or datetime.now(UTC))


def _utc(value: datetime) -> datetime:
    """Normalize SQLite's naive datetimes and aware timestamps for safe comparison."""
    return value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)
