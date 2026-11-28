"""Owner deletes a location (feature 007, US8, FR-060 to FR-063).

A location no class or series has ever used is removed, the others keep their order (1..n) and
the name is free again; any use in any class status refuses with 409 ``location_in_use``.
"""

import asyncio
from collections.abc import Iterator
from datetime import UTC, datetime, time, timedelta
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from fixtures.appearance import recording_audit
from fixtures.booking_api import booking_api, migrated_url
from fixtures.planning import add_location, add_planning_class, teacher_headers
from sqlalchemy import select

from studio.events.outbox import OutboxEvent
from studio.models import ClassSeries, ClassSession, Location
from studio.observability import location_deletions


@pytest.fixture
def database_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url("sqlite", tmp_path, monkeypatch)


@pytest.fixture(params=["sqlite", "postgresql"])
def planning_database_url(
    request: pytest.FixtureRequest, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> Iterator[str]:
    yield from migrated_url(request.param, tmp_path, monkeypatch)


def run(coroutine):
    asyncio.run(coroutine)


def _count(outcome: str) -> float:
    return location_deletions.labels(outcome=outcome)._value.get()


async def _add_series(sessions, boss: UUID) -> UUID:
    series_id = uuid4()
    async with sessions() as session, session.begin():
        session.add(
            ClassSeries(
                id=series_id,
                weekday=1,
                local_start_time=time(9, 0),
                duration_minutes=60,
                timezone="Europe/Paris",
                class_count=2,
                created_by_user_id=boss,
                idempotency_key=str(uuid4()),
            )
        )
    return series_id


async def _attach(sessions, class_id: UUID, series_id: UUID, position: int) -> None:
    async with sessions() as session, session.begin():
        item = await session.get(ClassSession, class_id)
        item.series_id = series_id
        item.series_position = position


def test_unused_location_is_deleted_and_positions_repacked(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            owner = teacher_headers(uuid4(), owner=True)
            first = await add_location(sessions, "Salle 1")
            second = await add_location(sessions, "Salle test")
            third = await add_location(sessions, "Jardin")
            before = _count("deleted")
            with recording_audit() as audit:
                response = await client.delete(f"/api/v1/admin/locations/{second}", headers=owner)
            assert response.status_code == 204
            assert _count("deleted") == before + 1
            assert len(audit.calls) == 1
            assert audit.calls[0]["eventType"] == "location.deleted"
            assert audit.calls[0]["metadata"] == {"locationId": str(second), "name": "Salle test"}

            listed = await client.get("/api/v1/admin/locations", headers=owner)
            assert [(i["id"], i["position"]) for i in listed.json()["items"]] == [
                (str(first), 1),
                (str(third), 2),
            ]
            again = await client.post(
                "/api/v1/admin/locations", json={"name": "salle test"}, headers=owner
            )
            assert again.status_code == 201
            assert again.json()["position"] == 3
            missing = await client.delete(f"/api/v1/admin/locations/{second}", headers=owner)
            assert missing.status_code == 404
            async with sessions() as session:
                events = await session.scalars(select(OutboxEvent))
                assert events.all() == []

    run(scenario())


@pytest.mark.parametrize("class_status", ["scheduled", "completed", "cancelled", "archived"])
def test_location_in_use_is_refused_in_every_status(database_url: str, class_status: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            boss = uuid4()
            owner = teacher_headers(boss, owner=True)
            room = await add_location(sessions, "Salle 1")
            other = await add_location(sessions, "Jardin")
            start = datetime.now(UTC) - timedelta(days=40)
            ids = [
                await add_planning_class(
                    sessions,
                    teacher_id=boss,
                    starts_at=start + timedelta(days=7 * n),
                    location_id=room,
                    status=class_status,
                )
                for n in range(3)
            ]
            series = await _add_series(sessions, boss)
            await _attach(sessions, ids[0], series, 1)
            await _attach(sessions, ids[1], series, 2)
            before = _count("in_use")
            response = await client.delete(f"/api/v1/admin/locations/{room}", headers=owner)
            assert response.status_code == 409
            body = response.json()
            assert body["code"] == "location_in_use"
            assert (body["classCount"], body["seriesCount"]) == (3, 1)
            assert _count("in_use") == before + 1
            async with sessions() as session:
                assert await session.get(Location, room) is not None
                assert await session.get(Location, other) is not None
                rows = (await session.scalars(select(ClassSession))).all()
                assert len(rows) == 3
                assert {row.location_id for row in rows} == {room}
                assert {row.status for row in rows} == {class_status}

    run(scenario())


def test_if_match_is_ignored(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            owner = teacher_headers(uuid4(), owner=True)
            first = await add_location(sessions, "Salle 1")
            second = await add_location(sessions, "Salle 2")
            with recording_audit():
                plain = await client.delete(f"/api/v1/admin/locations/{first}", headers=owner)
                guarded = await client.delete(
                    f"/api/v1/admin/locations/{second}", headers={**owner, "If-Match": '"7"'}
                )
            assert (plain.status_code, guarded.status_code) == (204, 204)

    run(scenario())


def test_audit_unavailable_deletes_nothing(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            owner = teacher_headers(uuid4(), owner=True)
            room = await add_location(sessions, "Salle 1")
            with recording_audit(fail=True):
                response = await client.delete(f"/api/v1/admin/locations/{room}", headers=owner)
            assert response.status_code == 503
            async with sessions() as session:
                assert await session.get(Location, room) is not None

    run(scenario())


def test_class_creation_refuses_a_deleted_location(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            owner = teacher_headers(uuid4(), owner=True)
            room = await add_location(sessions, "Salle 1")
            with recording_audit():
                assert (
                    await client.delete(f"/api/v1/admin/locations/{room}", headers=owner)
                ).status_code == 204
            response = await client.post("/api/v1/classes", json=_class_body(room), headers=owner)
            assert response.status_code == 422
            assert response.json()["code"] == "class.location_inactive"

    run(scenario())


def _class_body(room: UUID) -> dict:
    start = datetime.now(UTC) + timedelta(days=5)
    return {
        "title": "Flow",
        "startsAt": start.isoformat(),
        "endsAt": (start + timedelta(hours=1)).isoformat(),
        "capacity": 10,
        "locationId": str(room),
    }


def test_delete_racing_class_creation_leaves_exactly_one(planning_database_url: str) -> None:
    if not planning_database_url.startswith("postgresql"):
        pytest.skip("the foreign-key race needs PostgreSQL (STUDIO_TEST_POSTGRES_URL)")

    async def scenario() -> None:
        async with booking_api(planning_database_url) as (client, sessions):
            owner = teacher_headers(uuid4(), owner=True)
            room = await add_location(sessions, "Salle 1")
            with recording_audit():
                deleted, created = await asyncio.gather(
                    client.delete(f"/api/v1/admin/locations/{room}", headers=owner),
                    client.post("/api/v1/classes", json=_class_body(room), headers=owner),
                )
            assert (deleted.status_code == 204) != (created.status_code == 201), (
                deleted.status_code,
                created.status_code,
            )
            assert deleted.status_code in (204, 409)
            assert created.status_code in (201, 422)

    run(scenario())
