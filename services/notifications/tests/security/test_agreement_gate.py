"""The end-user agreement gate on notifications' routes that read the principal directly
(FR-063): a signed-in student who owes the agreement gets 428; signed-out visitors keep their
public-only realtime ticket; owners and professors are never gated."""

import asyncio
from collections.abc import Iterator
from pathlib import Path
from uuid import uuid4

import httpx
import pytest
from alembic import command
from alembic.config import Config
from fastapi import Request
from iris_security.authorization import Principal, Role
from iris_security.http import optional_principal
from iris_security.principal import principal_from_status
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from notifications import db
from notifications.main import app

ALEMBIC_INI = Path(__file__).parents[2] / "alembic.ini"
STUDIO = uuid4()


@pytest.fixture
def database(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[async_sessionmaker]:
    url = f"sqlite+aiosqlite:///{tmp_path / 'n.sqlite'}"
    monkeypatch.setenv("NOTIFICATIONS_DATABASE_URL", url)
    command.upgrade(Config(str(ALEMBIC_INI)), "head")
    engine = create_async_engine(url)
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    monkeypatch.setattr(db, "engine", engine)
    monkeypatch.setattr(db, "session_factory", sessions)
    monkeypatch.setenv("IRIS_ENV", "test")
    monkeypatch.setenv("IRIS_TEST_SIGNIN", "true")
    yield sessions
    asyncio.run(engine.dispose())


def _principal(role: str, required: bool) -> Principal:
    principal = principal_from_status(
        {
            "active": True,
            "userId": str(uuid4()),
            "roles": [role],
            "agreementAcceptanceRequired": required,
        },
        STUDIO,
    )
    assert principal is not None
    return principal


async def _call(principal: Principal | None, method: str, path: str) -> httpx.Response:
    async def current(_: Request) -> Principal | None:
        return principal

    previous = app.dependency_overrides.copy()
    app.dependency_overrides[optional_principal] = current
    try:
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://test"
        ) as client:
            return await client.request(method, f"/api/v1{path}")
    finally:
        app.dependency_overrides.clear()
        app.dependency_overrides.update(previous)


def test_gated_student_gets_428(database) -> None:
    response = asyncio.run(_call(_principal("student", True), "POST", "/realtime-tickets"))
    assert response.status_code == 428
    assert response.json()["type"] == "agreement-acceptance-required"
    assert response.json()["code"] == "agreement.acceptance_required"


def test_student_without_the_requirement_is_not_gated(database) -> None:
    response = asyncio.run(_call(_principal("student", False), "POST", "/realtime-tickets"))
    assert response.status_code == 201


def test_signed_out_visitors_still_get_a_public_ticket(database) -> None:
    response = asyncio.run(_call(None, "POST", "/realtime-tickets"))
    assert response.status_code == 201


@pytest.mark.parametrize("role", ["owner", "professor"])
def test_owners_and_professors_are_not_gated(database, role: str) -> None:
    assert Role(role) in _principal(role, True).roles
    response = asyncio.run(_call(_principal(role, True), "POST", "/realtime-tickets"))
    assert response.status_code == 201
