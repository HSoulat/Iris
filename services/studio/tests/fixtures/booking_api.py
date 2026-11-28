"""Booking API harness: migrated database, stubbed identity, and per-request principals."""

import os
from collections.abc import AsyncIterator, Iterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import UUID, uuid4

import httpx
import pytest
from alembic import command
from alembic.config import Config
from fastapi import Request
from iris_security.authorization import Principal, Role
from iris_security.http import optional_principal
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from studio.db import get_session
from studio.identity_directory import get_identity_directory
from studio.main import app
from studio.models import ClassSession, Studio

ALEMBIC_INI = Path(__file__).parents[2] / "alembic.ini"
POSTGRES_URL = os.environ.get("STUDIO_TEST_POSTGRES_URL")
STUDIO_ID = uuid4()


def migrated_url(kind: str, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    """Run every migration against a fresh SQLite file or the disposable Postgres database."""
    if kind == "postgresql":
        if not POSTGRES_URL:
            pytest.skip("STUDIO_TEST_POSTGRES_URL is not set")
        url = POSTGRES_URL
    else:
        url = f"sqlite+aiosqlite:///{tmp_path / 'studio.sqlite'}"
    monkeypatch.setenv("STUDIO_DATABASE_URL", url)
    config = Config(str(ALEMBIC_INI))
    command.downgrade(config, "base")
    command.upgrade(config, "heads")
    yield url
    command.downgrade(config, "base")


def student(user_id: UUID) -> dict[str, str]:
    return {"X-Test-User": str(user_id), "X-Test-Roles": "student"}


def headers(user_id: UUID, key: str | None = None, roles: str = "student") -> dict[str, str]:
    values = {"X-Test-User": str(user_id), "X-Test-Roles": roles}
    if key is not None:
        values["Idempotency-Key"] = key
    return values


def key() -> str:
    return uuid4().hex


async def _test_principal(request: Request) -> Principal | None:
    """Stand-in for Identity's status check; MFA is fresh for teacher roles."""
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


class AnyTeacherDirectory:
    """Every requested teacher is active; names are derived from the ID."""

    async def get_teacher_display_names(self, studio_id, teacher_ids):
        return {teacher_id: f"Teacher {str(teacher_id)[:4]}" for teacher_id in teacher_ids}

    async def get_active_teacher_names(self, studio_id, teacher_ids):
        return await self.get_teacher_display_names(studio_id, teacher_ids)


class FakeIdentityProfiles:
    """Stands in for Identity's roster profile lookup."""

    async def post_json(self, path, payload, *, operation, expected_statuses, request_id=None):
        return httpx.Response(
            200,
            json={
                "items": [
                    {"id": user_id, "displayName": "Student", "email": "student@iris.test"}
                    for user_id in payload["userIds"]
                ]
            },
        )


@asynccontextmanager
async def booking_api(url: str) -> AsyncIterator[tuple[httpx.AsyncClient, async_sessionmaker]]:
    engine = create_async_engine(url)
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    async with sessions() as session, session.begin():
        session.add(Studio(id=STUDIO_ID, name="Iris", timezone="Europe/Paris", currency="EUR"))

    async def get_test_session() -> AsyncIterator[AsyncSession]:
        async with sessions() as session:
            yield session

    previous = app.dependency_overrides.copy()
    app.dependency_overrides[get_session] = get_test_session
    # Stub callers by default; the caller override answers from X-Test-User and X-Test-Roles.
    app.dependency_overrides[optional_principal] = _test_principal
    app.dependency_overrides[get_identity_directory] = AnyTeacherDirectory
    previous_identity = getattr(app.state, "identity_client", None)
    app.state.identity_client = FakeIdentityProfiles()
    try:
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://test"
        ) as client:
            yield client, sessions
    finally:
        app.dependency_overrides.clear()
        app.dependency_overrides.update(previous)
        app.state.identity_client = previous_identity
        await engine.dispose()


async def add_class(
    sessions: async_sessionmaker,
    *,
    teacher_id: UUID | None = None,
    capacity: int = 10,
    price_minor: int = 0,
    starts_in: timedelta = timedelta(days=3),
) -> UUID:
    class_id = uuid4()
    starts_at = datetime.now(UTC) + starts_in
    async with sessions() as session, session.begin():
        session.add(
            ClassSession(
                id=class_id,
                teacher_user_id=teacher_id or uuid4(),
                title="Flow",
                starts_at=starts_at,
                ends_at=starts_at + timedelta(hours=1),
                studio_timezone="Europe/Paris",
                capacity=capacity,
                price_minor=price_minor,
                status="scheduled",
                version=1,
                created_by_user_id=uuid4(),
            )
        )
    return class_id
