"""Conflict warnings for the scheduling form (feature 004, FR-017, FR-026, T020).

``POST /admin/classes/conflicts`` is read-only and never blocks: it reports, per requested
interval, scheduled classes that overlap for the same teacher or the same location.
"""

import asyncio
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import uuid4

import pytest
from fixtures.booking_api import booking_api, migrated_url
from fixtures.planning import add_location, add_planning_class, teacher_headers


@pytest.fixture
def database_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url("sqlite", tmp_path, monkeypatch)


def run(coroutine):
    asyncio.run(coroutine)


START = (datetime.now(UTC) + timedelta(days=10)).replace(hour=16, minute=0, second=0, microsecond=0)


def interval(start: datetime = START, minutes: int = 60) -> dict[str, str]:
    return {
        "startsAt": start.isoformat(),
        "endsAt": (start + timedelta(minutes=minutes)).isoformat(),
    }


def test_overlaps_by_teacher_location_or_both(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            boss, prof, other = uuid4(), uuid4(), uuid4()
            room = await add_location(sessions, "Salle 1")
            same_teacher = await add_planning_class(
                sessions, teacher_id=prof, starts_at=START + timedelta(minutes=30)
            )
            same_room = await add_planning_class(
                sessions, teacher_id=other, starts_at=START, location_id=room
            )
            both = await add_planning_class(
                sessions, teacher_id=prof, starts_at=START - timedelta(minutes=30), location_id=room
            )
            # Back to back, cancelled, and archived classes are not conflicts.
            await add_planning_class(
                sessions, teacher_id=prof, starts_at=START + timedelta(hours=1), location_id=room
            )
            await add_planning_class(
                sessions, teacher_id=prof, starts_at=START, location_id=room, status="cancelled"
            )
            await add_planning_class(
                sessions, teacher_id=prof, starts_at=START, location_id=room, status="archived"
            )

            response = await client.post(
                "/api/v1/admin/classes/conflicts",
                json={"intervals": [interval()], "teacherId": str(prof), "locationId": str(room)},
                headers=teacher_headers(boss, owner=True),
            )
            assert response.status_code == 200
            conflicts = response.json()["items"][0]["conflicts"]
            reasons = {item["classId"]: sorted(item["reasons"]) for item in conflicts}
            assert reasons == {
                str(same_teacher): ["teacher"],
                str(same_room): ["location"],
                str(both): ["location", "teacher"],
            }
            assert {
                item["locationName"] for item in conflicts if item["classId"] != str(same_teacher)
            } == {"Salle 1"}

            excluded = await client.post(
                "/api/v1/admin/classes/conflicts",
                json={
                    "intervals": [interval()],
                    "teacherId": str(prof),
                    "locationId": str(room),
                    "excludeClassIds": [str(both), str(same_room)],
                },
                headers=teacher_headers(boss, owner=True),
            )
            assert [c["classId"] for c in excluded.json()["items"][0]["conflicts"]] == [
                str(same_teacher)
            ]

    run(scenario())


def test_no_location_never_gives_a_location_conflict(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            boss, other = uuid4(), uuid4()
            await add_planning_class(sessions, teacher_id=other, starts_at=START)
            response = await client.post(
                "/api/v1/admin/classes/conflicts",
                json={"intervals": [interval()], "teacherId": str(boss), "locationId": None},
                headers=teacher_headers(boss, owner=True),
            )
            assert response.json()["items"] == [{"conflicts": []}]

    run(scenario())


def test_up_to_52_intervals_answered_in_order(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            boss = uuid4()
            await add_planning_class(
                sessions, teacher_id=boss, starts_at=START + timedelta(weeks=3)
            )
            intervals = [interval(START + timedelta(weeks=week)) for week in range(52)]
            response = await client.post(
                "/api/v1/admin/classes/conflicts",
                json={"intervals": intervals, "teacherId": str(boss)},
                headers=teacher_headers(boss, owner=True),
            )
            items = response.json()["items"]
            assert len(items) == 52
            assert [index for index, item in enumerate(items) if item["conflicts"]] == [3]

            too_many = await client.post(
                "/api/v1/admin/classes/conflicts",
                json={"intervals": [*intervals, interval()], "teacherId": str(boss)},
                headers=teacher_headers(boss, owner=True),
            )
            assert too_many.status_code == 422

    run(scenario())
