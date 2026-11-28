"""Feature 012 US2 (FR-007, FR-011): ``GET /api/v1/me/teaching/current-class``.

Runs at the studio API and database boundary with a fixed clock injected through ``get_now``.
"""

import asyncio
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from fixtures.booking_api import booking_api, migrated_url
from fixtures.planning import add_planning_class, teacher_headers

from studio.api.rosters import get_now
from studio.main import app
from studio.models import ClassSession
from studio.observability import registry

URL = "/api/v1/me/teaching/current-class"
NOW = datetime(2026, 3, 3, 10, 0, tzinfo=UTC)
OUTCOMES = ("in_progress", "starting_soon", "just_ended", "next", "none", "refused")


@pytest.fixture
def database_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url("sqlite", tmp_path, monkeypatch)


@pytest.fixture(autouse=True)
def _clock() -> Iterator[None]:
    app.dependency_overrides[get_now] = lambda: NOW
    yield
    app.dependency_overrides.pop(get_now, None)


def picks(outcome: str) -> float:
    value = registry.get_sample_value("iris_studio_my_class_picks_total", {"outcome": outcome})
    return value or 0.0


def minutes(delta: int) -> datetime:
    return NOW + timedelta(minutes=delta)


# (outcome, class start offset from NOW in minutes, length in minutes)
CASES = [
    ("in_progress", -20, 60),
    ("starting_soon", 20, 60),
    ("just_ended", -80, 60),
    ("next", 24 * 60, 60),
]


@pytest.mark.parametrize(("outcome", "offset", "length"), CASES)
def test_each_outcome_returns_its_class_and_is_counted(
    database_url: str, outcome: str, offset: int, length: int
) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            prof = uuid4()
            class_id = await add_planning_class(
                sessions,
                teacher_id=prof,
                starts_at=minutes(offset),
                minutes=length,
                title="Vinyasa",
            )
            before = picks(outcome)
            response = await client.get(URL, headers=teacher_headers(prof))
            assert response.status_code == 200
            data = response.json()
            assert data["outcome"] == outcome
            assert data["class"]["id"] == str(class_id)
            assert data["class"]["title"]["fr"] == "Vinyasa"
            assert "en" in data["class"]["title"]
            assert datetime.fromisoformat(data["class"]["startsAt"]) == minutes(offset)
            assert datetime.fromisoformat(data["class"]["endsAt"]) == minutes(offset + length)
            assert picks(outcome) == before + 1

    asyncio.run(scenario())


def test_none_returns_null_class_and_is_counted(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, _sessions):
            before = picks("none")
            response = await client.get(URL, headers=teacher_headers(uuid4()))
            assert response.status_code == 200
            assert response.json() == {"outcome": "none", "class": None}
            assert picks("none") == before + 1

    asyncio.run(scenario())


def test_cancelled_classes_are_skipped(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            prof = uuid4()
            await add_planning_class(
                sessions, teacher_id=prof, starts_at=minutes(-20), status="cancelled"
            )
            await add_planning_class(
                sessions, teacher_id=prof, starts_at=minutes(10), status="cancelled"
            )
            upcoming = await add_planning_class(
                sessions, teacher_id=prof, starts_at=minutes(3 * 24 * 60)
            )
            data = (await client.get(URL, headers=teacher_headers(prof))).json()
            assert data["outcome"] == "next"
            assert data["class"]["id"] == str(upcoming)

    asyncio.run(scenario())


def test_completed_classes_count(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            prof = uuid4()
            done = await add_planning_class(
                sessions, teacher_id=prof, starts_at=minutes(-80), status="completed"
            )
            data = (await client.get(URL, headers=teacher_headers(prof))).json()
            assert data["outcome"] == "just_ended"
            assert data["class"]["id"] == str(done)

    asyncio.run(scenario())


def test_class_cancelled_after_first_lookup_is_skipped_on_the_next_press(
    database_url: str,
) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            prof = uuid4()
            class_id = await add_planning_class(sessions, teacher_id=prof, starts_at=minutes(-20))
            first = (await client.get(URL, headers=teacher_headers(prof))).json()
            assert first["class"]["id"] == str(class_id)
            async with sessions() as session, session.begin():
                (await session.get(ClassSession, class_id)).status = "cancelled"
            second = (await client.get(URL, headers=teacher_headers(prof))).json()
            assert second == {"outcome": "none", "class": None}

    asyncio.run(scenario())


def test_reassigned_class_moves_to_the_new_professor(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            old, new = uuid4(), uuid4()
            class_id = await add_planning_class(sessions, teacher_id=old, starts_at=minutes(-20))
            assert (await client.get(URL, headers=teacher_headers(old))).json()["class"]["id"] == (
                str(class_id)
            )
            async with sessions() as session, session.begin():
                (await session.get(ClassSession, class_id)).teacher_user_id = new
            assert (await client.get(URL, headers=teacher_headers(old))).json()["class"] is None
            moved = (await client.get(URL, headers=teacher_headers(new))).json()
            assert moved["outcome"] == "in_progress"
            assert moved["class"]["id"] == str(class_id)

    asyncio.run(scenario())


def test_response_is_not_cacheable(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, _sessions):
            response = await client.get(URL, headers=teacher_headers(uuid4()))
            assert response.status_code == 200
            assert response.headers["cache-control"] == "no-store"

    asyncio.run(scenario())


def test_counter_has_only_the_outcome_label(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            prof = uuid4()
            await add_planning_class(sessions, teacher_id=prof, starts_at=minutes(-20))
            assert (await client.get(URL, headers=teacher_headers(prof))).status_code == 200

    asyncio.run(scenario())
    samples = [
        sample
        for family in registry.collect()
        for sample in family.samples
        if sample.name == "iris_studio_my_class_picks_total"
    ]
    assert samples, "counter must exist and have samples"
    for sample in samples:
        assert set(sample.labels) == {"outcome"}
        assert sample.labels["outcome"] in OUTCOMES


def test_pick_is_made_at_request_time(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            prof = uuid4()
            class_id: UUID = await add_planning_class(
                sessions, teacher_id=prof, starts_at=minutes(20)
            )
            first = (await client.get(URL, headers=teacher_headers(prof))).json()
            assert first["outcome"] == "starting_soon"
            app.dependency_overrides[get_now] = lambda: minutes(25)
            second = (await client.get(URL, headers=teacher_headers(prof))).json()
            assert second["outcome"] == "in_progress"
            assert second["class"]["id"] == str(class_id)

    asyncio.run(scenario())
