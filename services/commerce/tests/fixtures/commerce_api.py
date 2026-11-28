"""Commerce API harness: migrated database, sandbox provider, fake Studio, test principals."""

import json
import os
from collections.abc import AsyncIterator, Iterator
from contextlib import asynccontextmanager, contextmanager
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
from iris_security.http import optional_principal
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from commerce.db import get_session
from commerce.domain.pass_ledger import grant
from commerce.main import app
from commerce.models import StudentPass
from commerce.providers.payment_provider import SandboxPaymentProvider
from commerce.studio_client import BookingQuote, StudioProfile

ALEMBIC_INI = Path(__file__).parents[2] / "alembic.ini"
POSTGRES_URL = os.environ.get("COMMERCE_TEST_POSTGRES_URL")
STUDIO_ID = uuid4()
WEBHOOK_SECRET = "s" * 40


def migrated_url(kind: str, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    if kind == "postgresql":
        if not POSTGRES_URL:
            pytest.skip("COMMERCE_TEST_POSTGRES_URL is not set")
        url = POSTGRES_URL
    else:
        url = f"sqlite+aiosqlite:///{tmp_path / 'commerce.sqlite'}"
    monkeypatch.setenv("COMMERCE_DATABASE_URL", url)
    config = Config(str(ALEMBIC_INI))
    command.downgrade(config, "base")
    command.upgrade(config, "head")
    yield url
    command.downgrade(config, "base")


def headers(user_id: UUID, key: str | None = None, roles: str = "student") -> dict[str, str]:
    values = {"X-Test-User": str(user_id), "X-Test-Roles": roles}
    if key is not None:
        values["Idempotency-Key"] = key
    return values


def key() -> str:
    return uuid4().hex


@dataclass
class FakeStudio:
    """Records settlement calls; ``reject`` makes confirmations fail as if expired."""

    bookings: dict[UUID, BookingQuote] = field(default_factory=dict)
    reject: bool = False
    timezone: str = "Europe/Paris"
    confirm_calls: list[dict[str, Any]] = field(default_factory=list)
    expire_calls: list[dict[str, Any]] = field(default_factory=list)

    def add_booking(self, student: UUID, price_minor: int = 1500) -> UUID:
        booking_id = uuid4()
        self.bookings[booking_id] = BookingQuote(
            booking_id=booking_id,
            student_id=student,
            status="pending_payment",
            price_minor=price_minor,
            currency="EUR",
            expires_at=(datetime.now(UTC) + timedelta(minutes=10)).isoformat(),
            class_starts_at=(datetime.now(UTC) + timedelta(days=2)).isoformat(),
            raw={},
            class_title="Flux du matin",
            class_title_en="Morning flow",
        )
        return booking_id

    async def get_studio(self) -> StudioProfile:
        return StudioProfile(timezone=self.timezone, currency="EUR")

    async def quote(self, booking_id: UUID) -> BookingQuote | None:
        return self.bookings.get(UUID(str(booking_id)))

    async def confirm(self, booking_id, *, settlement_type, reference, idempotency_key):
        self.confirm_calls.append({"booking": booking_id, "key": idempotency_key})
        if self.reject:
            return None
        return {
            "id": str(booking_id),
            "classId": str(uuid4()),
            "status": "confirmed",
            "paymentStatus": None,
            "createdAt": datetime.now(UTC).isoformat(),
            "expiresAt": None,
            "cancellationOutcome": None,
        }

    async def expire(self, booking_id, *, reason, idempotency_key):
        self.expire_calls.append({"booking": booking_id, "reason": reason})


async def _test_principal(request: Request) -> Principal | None:
    user = request.headers.get("X-Test-User")
    if user is None:
        return None
    roles = frozenset(Role(role) for role in request.headers.get("X-Test-Roles", "").split(","))
    return Principal(
        user_id=UUID(user),
        roles=roles,
        studio_id=STUDIO_ID,
        active=True,
        mfa_authenticated_at=None if request.headers.get("X-Test-No-MFA") else datetime.now(UTC),
    )


@dataclass
class Harness:
    client: httpx.AsyncClient
    sessions: async_sessionmaker
    studio: FakeStudio
    provider: SandboxPaymentProvider

    async def webhook(
        self,
        event_type: str,
        payment: str,
        event_id: str | None = None,
        signature: str | None = None,
    ) -> httpx.Response:
        body = json.dumps(
            {"id": event_id or uuid4().hex, "type": event_type, "data": {"payment": payment}}
        ).encode()
        return await self.client.post(
            "/api/v1/provider-webhooks/sandbox",
            content=body,
            headers={"Provider-Signature": signature or self.provider.sign(body)},
        )


@asynccontextmanager
async def commerce_api(url: str, provider=None) -> AsyncIterator[Harness]:
    from commerce.api import deps

    engine = create_async_engine(url)
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    studio = FakeStudio()
    provider = provider or SandboxPaymentProvider(WEBHOOK_SECRET, "https://sandbox.example.test")

    async def get_test_session() -> AsyncIterator[AsyncSession]:
        async with sessions() as session:
            yield session

    previous = app.dependency_overrides.copy()
    previous_state = {
        name: getattr(app.state, name, None) for name in ("payment_provider", "studio_client")
    }
    app.dependency_overrides[get_session] = get_test_session
    app.dependency_overrides[optional_principal] = _test_principal
    app.dependency_overrides[deps.studio_client] = lambda: studio
    app.dependency_overrides[deps.payment_provider] = lambda: provider
    app.state.payment_provider = provider
    app.state.studio_client = studio
    import commerce.api.provider_webhooks as webhooks

    original_client = webhooks.StudioClient
    webhooks.StudioClient = lambda _client: studio  # webhook builds its own wrapper
    try:
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://test"
        ) as client:
            yield Harness(client, sessions, studio, provider)
    finally:
        webhooks.StudioClient = original_client
        app.dependency_overrides.clear()
        app.dependency_overrides.update(previous)
        for name, value in previous_state.items():
            setattr(app.state, name, value)
        await engine.dispose()


async def seed_pass(sessions, student: UUID, sessions_count: int = 2) -> UUID:
    now = datetime.now(UTC)
    async with sessions() as session:
        student_pass = StudentPass(
            student_user_id=student,
            purchased_at=now,
            valid_from=now - timedelta(minutes=1),
            expires_at=now + timedelta(days=30),
            status="active",
        )
        session.add(student_pass)
        await session.flush()
        await grant(
            session,
            student_pass,
            sessions_count,
            idempotency_key=f"seed:{student_pass.id}",
            created_by="seed",
        )
        await session.commit()
        return student_pass.id


@dataclass
class FakeIdentity:
    """Stands in for the authenticated internal client used to write security audit events."""

    events: list[dict[str, Any]] = field(default_factory=list)
    fail: bool = False

    async def post_json(self, path, payload, *, operation, expected_statuses, request_id=None):
        if self.fail:
            raise httpx.ConnectError("identity down")
        self.events.append({"path": path, "operation": operation, **payload})
        return httpx.Response(201)


@contextmanager
def fake_identity(fail: bool = False) -> Iterator[FakeIdentity]:
    """Install a fake identity client on the app for the duration of a test."""
    identity = FakeIdentity(fail=fail)
    previous = getattr(app.state, "identity_client", None)
    app.state.identity_client = identity
    try:
        yield identity
    finally:
        app.state.identity_client = previous


@asynccontextmanager
async def async_fake_identity(fail: bool = False) -> AsyncIterator[FakeIdentity]:
    """``fake_identity`` for use beside ``commerce_api`` in one ``async with``."""
    with fake_identity(fail) as identity:
        yield identity
