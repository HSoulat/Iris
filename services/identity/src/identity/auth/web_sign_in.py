"""Web sign-in building blocks (feature 014): authorization requests, cookies, return target.

Only digests of the ``state`` and of the ``__Host-iris_auth`` binding cookie are stored. A
request is deleted by the first callback that finds it, whatever the outcome.
"""

import base64
import hashlib
import secrets
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from uuid import UUID

from fastapi import Response
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from identity.auth.web_sessions import issue_session_credentials, set_session_cookie
from identity.models.accounts import ApplicationSession, AuthorizationRequest, User

AUTH_COOKIE_NAME = "__Host-iris_auth"
REQUEST_LIFETIME = timedelta(minutes=10)
WEB_SESSION_LIFETIME = timedelta(hours=8)
MAX_RETURN_TO_LENGTH = 2048
_SECOND_FACTORS = frozenset({"otp", "recovery"})


def _random() -> str:
    return base64.urlsafe_b64encode(secrets.token_bytes(32)).rstrip(b"=").decode("ascii")


def new_state() -> str:
    return _random()


def new_nonce() -> str:
    return _random()


def new_code_verifier() -> str:
    """PKCE verifier: 43 characters of the unreserved set."""
    return _random()


def code_challenge(verifier: str) -> str:
    """The S256 challenge of a PKCE verifier."""
    digest_bytes = hashlib.sha256(verifier.encode("ascii")).digest()
    return base64.urlsafe_b64encode(digest_bytes).rstrip(b"=").decode("ascii")


def digest(value: str) -> str:
    """Hex SHA-256, the only form of ``state`` and binding values that is stored."""
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def safe_return_to(value: str | None) -> str:
    """Same-origin path only (same rule as the client's ``safeReturnTo``), otherwise ``/``."""
    if (
        not value
        or len(value) > MAX_RETURN_TO_LENGTH
        or not value.startswith("/")
        or value.startswith("//")
        or "\\" in value
        or any(ord(char) < 0x20 or ord(char) == 0x7F for char in value)
    ):
        return "/"
    return value


def has_second_factor(amr: object) -> bool:
    """True when the ID token's ``amr`` list shows an OTP or a recovery code."""
    return isinstance(amr, list) and any(item in _SECOND_FACTORS for item in amr)


def set_auth_cookie(response: Response, binding: str) -> None:
    response.set_cookie(
        key=AUTH_COOKIE_NAME,
        value=binding,
        max_age=int(REQUEST_LIFETIME.total_seconds()),
        path="/",
        secure=True,
        httponly=True,
        samesite="lax",
    )


def clear_auth_cookie(response: Response) -> None:
    response.delete_cookie(
        key=AUTH_COOKIE_NAME, path="/", secure=True, httponly=True, samesite="lax"
    )


@dataclass(frozen=True, slots=True)
class StartedRequest:
    """One-time values of a new authorization request (the browser gets them, not the table)."""

    state: str
    nonce: str
    challenge: str
    binding: str


async def purge_expired_requests(session: AsyncSession, now: datetime | None = None) -> int:
    """Delete authorization requests past their expiry; returns the count."""
    result = await session.execute(
        delete(AuthorizationRequest).where(
            AuthorizationRequest.expires_at < (now or datetime.now(UTC))
        )
    )
    return int(result.rowcount or 0)


async def create_request(
    session: AsyncSession,
    *,
    mode: str,
    return_to: str,
    session_id: UUID | None,
    now: datetime | None = None,
) -> StartedRequest:
    """Purge expired requests lazily, then store a new one and return its one-time values."""
    current = now or datetime.now(UTC)
    await purge_expired_requests(session, current)
    state, nonce, verifier, binding = new_state(), new_nonce(), new_code_verifier(), _random()
    session.add(
        AuthorizationRequest(
            state_digest=digest(state),
            binding_digest=digest(binding),
            nonce=nonce,
            code_verifier=verifier,
            mode=mode,
            return_to=return_to,
            session_id=session_id,
            expires_at=current + REQUEST_LIFETIME,
        )
    )
    return StartedRequest(state, nonce, code_challenge(verifier), binding)


async def consume_request(session: AsyncSession, state: str) -> AuthorizationRequest | None:
    """Find and delete the request for ``state``; None when unknown or already consumed."""
    row = await session.scalar(
        select(AuthorizationRequest).where(AuthorizationRequest.state_digest == digest(state))
    )
    if row is None:
        return None
    result = await session.execute(
        delete(AuthorizationRequest).where(AuthorizationRequest.id == row.id)
    )
    if result.rowcount != 1:  # a concurrent callback consumed it first
        return None
    return row


def request_is_valid(
    row: AuthorizationRequest, binding: str | None, now: datetime | None = None
) -> bool:
    """Not expired, and the binding cookie matches the stored digest."""
    expires = row.expires_at
    expires = expires.replace(tzinfo=UTC) if expires.tzinfo is None else expires
    if expires <= (now or datetime.now(UTC)) or not binding:
        return False
    return secrets.compare_digest(digest(binding), row.binding_digest)


def is_account_active(user: User) -> bool:
    return user.status == "active"


async def user_by_subject(session: AsyncSession, subject: str) -> User | None:
    return await session.scalar(select(User).where(User.identity_subject == subject))


def open_web_session(
    session: AsyncSession,
    response: Response,
    user: User,
    *,
    provider_session_id: str | None,
    second_factor: bool,
    now: datetime | None = None,
) -> ApplicationSession:
    """Create a web ``ApplicationSession`` and set its cookie on ``response``."""
    current = now or datetime.now(UTC)
    credentials = issue_session_credentials()
    app_session = ApplicationSession(
        id=credentials.session_id,
        user_id=user.id,
        session_type="web",
        provider_session_id=provider_session_id,
        credential_digest=credentials.cookie_digest,
        csrf_secret_digest=credentials.csrf_digest,
        issued_at=current,
        last_activity_at=current,
        expires_at=current + WEB_SESSION_LIFETIME,
        mfa_authenticated_at=current if second_factor else None,
    )
    session.add(app_session)
    set_session_cookie(
        response, credentials.cookie_value, int(WEB_SESSION_LIFETIME.total_seconds())
    )
    return app_session
