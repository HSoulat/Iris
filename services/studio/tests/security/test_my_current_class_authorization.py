"""Feature 012 US2 (SC-004, FR-006): who may call ``GET /api/v1/me/teaching/current-class``.

The endpoint uses ``READ_ASSIGNED_CLASS`` with no owner fallback: an owner without the
professor role is refused, and nobody ever sees another professor's class.
"""

import asyncio
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import uuid4

import pytest
from fixtures.booking_api import booking_api, headers, migrated_url
from fixtures.planning import add_planning_class, teacher_headers

from studio.api.rosters import get_now
from studio.main import app
from studio.observability import registry

URL = "/api/v1/me/teaching/current-class"
NOW = datetime(2026, 3, 3, 10, 0, tzinfo=UTC)


@pytest.fixture
def database_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url("sqlite", tmp_path, monkeypatch)


@pytest.fixture(autouse=True)
def _clock() -> Iterator[None]:
    app.dependency_overrides[get_now] = lambda: NOW
    yield
    app.dependency_overrides.pop(get_now, None)


def refused() -> float:
    value = registry.get_sample_value("iris_studio_my_class_picks_total", {"outcome": "refused"})
    return value or 0.0


def test_student_is_refused_and_counted(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            await add_planning_class(sessions, teacher_id=uuid4(), starts_at=NOW)
            before = refused()
            response = await client.get(URL, headers=headers(uuid4(), roles="student"))
            assert response.status_code == 403
            assert refused() == before + 1

    asyncio.run(scenario())


def test_owner_without_professor_role_is_refused_and_counted(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            owner = uuid4()
            await add_planning_class(sessions, teacher_id=owner, starts_at=NOW)
            before = refused()
            response = await client.get(URL, headers=teacher_headers(owner, owner=True))
            assert response.status_code == 403
            assert refused() == before + 1

    asyncio.run(scenario())


def test_professor_without_recent_mfa_is_refused_and_counted(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            prof = uuid4()
            await add_planning_class(sessions, teacher_id=prof, starts_at=NOW)
            before = refused()
            response = await client.get(URL, headers=teacher_headers(prof, mfa=False))
            assert response.status_code == 403
            assert refused() == before + 1

    asyncio.run(scenario())


def test_request_without_a_token_is_401(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, _sessions):
            response = await client.get(URL)
            assert response.status_code == 401

    asyncio.run(scenario())


def test_owner_who_is_also_professor_gets_only_their_own_classes(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            both, other = uuid4(), uuid4()
            await add_planning_class(
                sessions, teacher_id=other, starts_at=NOW - timedelta(minutes=10)
            )
            mine = await add_planning_class(
                sessions, teacher_id=both, starts_at=NOW + timedelta(days=1)
            )
            response = await client.get(URL, headers=headers(both, roles="owner,professor"))
            assert response.status_code == 200
            data = response.json()
            assert data["outcome"] == "next"
            assert data["class"]["id"] == str(mine)

    asyncio.run(scenario())


def test_another_professors_classes_are_never_returned(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            prof, other = uuid4(), uuid4()
            for offset in (-20, 10, -80, 24 * 60):
                await add_planning_class(
                    sessions, teacher_id=other, starts_at=NOW + timedelta(minutes=offset)
                )
            response = await client.get(URL, headers=teacher_headers(prof))
            assert response.status_code == 200
            assert response.json() == {"outcome": "none", "class": None}

    asyncio.run(scenario())
