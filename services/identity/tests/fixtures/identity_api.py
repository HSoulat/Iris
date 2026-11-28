"""Identity API harness: migrated database, seeded accounts, and per-request principals."""

import logging
import os
from collections.abc import AsyncIterator, Iterator
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
from alembic import command
from alembic.config import Config
from fastapi import Request
from iris_security.authorization import Principal, Role
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from identity.auth.principal import require_principal
from identity.db import get_session
from identity.main import app
from identity.models.accounts import ApplicationSession, RoleAssignment, User

ALEMBIC_INI = Path(__file__).parents[2] / "alembic.ini"
POSTGRES_URL = os.environ.get("IDENTITY_TEST_POSTGRES_URL")
STUDIO_ID = uuid4()


def migrated_url(kind: str, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    if kind == "postgresql":
        if not POSTGRES_URL:
            pytest.skip("IDENTITY_TEST_POSTGRES_URL is not set")
        url = POSTGRES_URL
    else:
        url = f"sqlite+aiosqlite:///{tmp_path / 'identity.sqlite'}"
    monkeypatch.setenv("IDENTITY_DATABASE_URL", url)
    monkeypatch.setenv("IRIS_STUDIO_ID", str(STUDIO_ID))
    config = Config(str(ALEMBIC_INI))
    command.downgrade(config, "base")
    command.upgrade(config, "head")
    yield url
    command.downgrade(config, "base")


def as_user(user_id: UUID, roles: str, key: str | None = None) -> dict[str, str]:
    values = {"X-Test-User": str(user_id), "X-Test-Roles": roles}
    if key:
        values["Idempotency-Key"] = key
    return values


async def _test_principal(request: Request) -> Principal:
    from fastapi import HTTPException

    user = request.headers.get("X-Test-User")
    if user is None:
        raise HTTPException(status_code=401, detail="Authentication is required")
    roles = frozenset(
        Role(role) for role in request.headers.get("X-Test-Roles", "").split(",") if role
    )
    mfa = None if request.headers.get("X-Test-No-MFA") else datetime.now(UTC)
    # Recent sign-in by default; X-Test-Stale-Sign-In gives one older than the 15-minute window.
    signed_in = datetime.now(UTC) - (
        timedelta(minutes=20) if request.headers.get("X-Test-Stale-Sign-In") else timedelta()
    )
    return Principal(
        user_id=UUID(user),
        roles=roles,
        studio_id=STUDIO_ID,
        active=True,
        mfa_authenticated_at=mfa,
        authenticated_at=signed_in,
    )


class FakeWorkloadVerifier:
    """Accepts tokens shaped `service:<name>:<operation>[,<operation>...]` as workload JWTs.

    Every other token is rejected like a bad signature, so `require_service` runs its real
    service and operation checks against the decoded claims.
    """

    def verify_access_token(self, token: str) -> dict[str, Any]:
        import jwt

        kind, _, rest = token.partition(":")
        service, _, operations = rest.partition(":")
        if kind != "service" or not service:
            raise jwt.InvalidTokenError("not a workload token")
        now = datetime.now(UTC)
        return {
            "sub": f"service:{service}",
            "client_id": service,
            "token_use": "service",
            "iat": now.timestamp(),
            "exp": (now + timedelta(minutes=4)).timestamp(),
            "scope": operations.replace(",", " "),
        }


def as_service(service: str, *operations: str) -> dict[str, str]:
    """Authorization header for a workload token accepted by `FakeWorkloadVerifier`."""
    return {"Authorization": f"Bearer service:{service}:{','.join(operations)}"}


@dataclass
class FakeStudioInternal:
    """Answers Identity's unresolved-classes and cancel-unbooked calls; records each call."""

    unresolved: list[dict[str, Any]] = field(default_factory=list)
    calls: list[tuple[str, str]] = field(default_factory=list)

    async def post_json(self, path, payload, *, operation, expected_statuses, request_id=None):
        self.calls.append((path, operation))
        if path.endswith("/cancel-unbooked-classes"):
            return httpx.Response(200, json={"cancelledCount": 0})
        return httpx.Response(200, json={"items": self.unresolved})


@dataclass
class FakeKeycloakAdmin:
    """Records email updates; ``result`` is what the adapter answers next."""

    result: str = "updated"
    calls: list[tuple[str, str]] = field(default_factory=list)

    async def update_email(self, subject: str, email: str):
        from identity.keycloak_admin import EmailUpdateResult

        self.calls.append((subject, email))
        return EmailUpdateResult(self.result)


@dataclass
class FakeNotifications:
    """Answers account-email calls with ``status`` (202 sent, 502 failed, 200 not configured)."""

    status: int = 202
    raises: bool = False
    sent: list[dict[str, Any]] = field(default_factory=list)

    async def post_json(self, path, payload, *, operation, expected_statuses, request_id=None):
        if self.raises:
            raise RuntimeError("notifications unreachable")
        assert path == "/internal/v1/account-emails"
        assert operation == "notifications.account_email.send"
        self.sent.append(payload)
        return httpx.Response(self.status, json={})


@dataclass
class Harness:
    client: httpx.AsyncClient
    sessions: async_sessionmaker
    studio: FakeStudioInternal
    keycloak: FakeKeycloakAdmin = field(default_factory=FakeKeycloakAdmin)
    notifications: FakeNotifications = field(default_factory=FakeNotifications)

    async def add_user(
        self, email: str, roles: tuple[str, ...] = ("student",), name: str = "User"
    ) -> UUID:
        user_id = uuid4()
        async with self.sessions() as session, session.begin():
            session.add(
                User(
                    id=user_id,
                    identity_subject=f"sub-{user_id}",
                    email=email,
                    display_name=name,
                    status="active",
                )
            )
            await session.flush()
            for role in roles:
                session.add(
                    RoleAssignment(user_id=user_id, role=role, studio_id=STUDIO_ID, status="active")
                )
        return user_id

    async def add_session(
        self, user_id: UUID, *, idle_for: timedelta, provider_session_id: str = "sid-1"
    ) -> UUID:
        now = datetime.now(UTC)
        session_id = uuid4()
        async with self.sessions() as session, session.begin():
            session.add(
                ApplicationSession(
                    id=session_id,
                    user_id=user_id,
                    session_type="native",
                    provider_session_id=provider_session_id,
                    issued_at=now - idle_for,
                    last_activity_at=now - idle_for,
                    expires_at=now + timedelta(hours=8),
                    mfa_authenticated_at=now - idle_for,
                )
            )
        return session_id


@dataclass(frozen=True)
class WebSession:
    """Raw browser credentials for a seeded web session (tests only)."""

    id: UUID
    cookie: str
    csrf: str


async def add_web_session(
    sessions: async_sessionmaker,
    user_id: UUID,
    *,
    now: datetime | None = None,
) -> WebSession:
    """Insert an active, MFA-verified web session and return its raw credentials."""
    from identity.auth.web_sessions import issue_session_credentials

    current = now or datetime.now(UTC)
    credentials = issue_session_credentials()
    async with sessions() as session, session.begin():
        session.add(
            ApplicationSession(
                id=credentials.session_id,
                user_id=user_id,
                session_type="web",
                credential_digest=credentials.cookie_digest,
                csrf_secret_digest=credentials.csrf_digest,
                issued_at=current,
                last_activity_at=current,
                expires_at=current + timedelta(hours=8),
                mfa_authenticated_at=current,
            )
        )
    return WebSession(credentials.session_id, credentials.cookie_value, credentials.csrf_token)


@asynccontextmanager
async def identity_api(url: str, *, real_auth: bool = False) -> AsyncIterator[Harness]:
    """API client on a migrated database; `real_auth` keeps the real cookie/bearer principal."""
    # Alembic's fileConfig() disables loggers created before a migration ran; switch the
    # identity ones back on so tests that capture logs do not pass vacuously.
    for name, logger in logging.root.manager.loggerDict.items():
        if name.startswith("identity") and isinstance(logger, logging.Logger):
            logger.disabled = False
    engine = create_async_engine(url)
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    studio = FakeStudioInternal()

    async def get_test_session() -> AsyncIterator[AsyncSession]:
        async with sessions() as session:
            yield session

    previous = app.dependency_overrides.copy()
    previous_client = getattr(app.state, "studio_client", None)
    previous_verifier = getattr(app.state, "workload_token_verifier", None)
    app.dependency_overrides[get_session] = get_test_session
    if not real_auth:
        app.dependency_overrides[require_principal] = _test_principal
    previous_keycloak = getattr(app.state, "keycloak_admin", None)
    previous_notifications = getattr(app.state, "notifications_client", None)
    keycloak = FakeKeycloakAdmin()
    # A test may have put its own notifications client on app state first; keep it.
    notifications = previous_notifications or FakeNotifications()
    app.state.studio_client = studio
    app.state.keycloak_admin = keycloak
    app.state.notifications_client = notifications
    app.state.workload_token_verifier = FakeWorkloadVerifier()
    try:
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://test"
        ) as client:
            yield Harness(client, sessions, studio, keycloak, notifications)
    finally:
        app.dependency_overrides.clear()
        app.dependency_overrides.update(previous)
        app.state.studio_client = previous_client
        app.state.keycloak_admin = previous_keycloak
        app.state.notifications_client = previous_notifications
        app.state.workload_token_verifier = previous_verifier
        await engine.dispose()
