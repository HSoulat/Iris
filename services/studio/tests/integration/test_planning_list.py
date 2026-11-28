"""Planning list and class detail (feature 004, US2, T041, T099).

``GET /admin/classes`` needs a ``from``/``to`` window, filters by scope, teacher, level and
location, hides archived classes unless asked, and pages through ``(startsAt, id)``.
``GET /admin/classes/{classId}`` reads one class in any status.
"""

import asyncio
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from fixtures.booking_api import booking_api, migrated_url
from fixtures.planning import add_location, add_planning_class, teacher_headers

from studio.identity_directory import get_identity_directory
from studio.main import app
from studio.models import ClassLevel, ClassSession


@pytest.fixture
def database_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url("sqlite", tmp_path, monkeypatch)


def run(coroutine):
    asyncio.run(coroutine)


MONDAY = (datetime.now(UTC) + timedelta(days=14)).replace(hour=0, minute=0, second=0, microsecond=0)
WINDOW = {"from": MONDAY.isoformat(), "to": (MONDAY + timedelta(days=7)).isoformat()}


async def listing(client, who: dict[str, str], **params) -> dict:
    response = await client.get("/api/v1/admin/classes", params={**WINDOW, **params}, headers=who)
    assert response.status_code == 200, response.text
    return response.json()


def ids(page: dict) -> list[str]:
    return [item["id"] for item in page["items"]]


def test_window_is_required_and_results_are_ordered(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            boss = uuid4()
            owner = teacher_headers(boss, owner=True)
            assert (await client.get("/api/v1/admin/classes", headers=owner)).status_code == 422
            late = await add_planning_class(
                sessions, teacher_id=boss, starts_at=MONDAY + timedelta(days=2, hours=18)
            )
            early = await add_planning_class(
                sessions, teacher_id=boss, starts_at=MONDAY + timedelta(hours=9)
            )
            # Outside the window.
            await add_planning_class(
                sessions, teacher_id=boss, starts_at=MONDAY + timedelta(days=8)
            )
            assert ids(await listing(client, owner)) == [str(early), str(late)]

    run(scenario())


def test_filters_scope_teacher_level_location_and_archived(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            boss, prof = uuid4(), uuid4()
            owner = teacher_headers(boss, owner=True)
            room = await add_location(sessions, "Salle 1")
            mine = await add_planning_class(
                sessions, teacher_id=boss, starts_at=MONDAY + timedelta(hours=9), location_id=room
            )
            theirs = await add_planning_class(
                sessions, teacher_id=prof, starts_at=MONDAY + timedelta(hours=10)
            )
            cancelled = await add_planning_class(
                sessions,
                teacher_id=prof,
                starts_at=MONDAY + timedelta(hours=11),
                status="cancelled",
            )
            archived = await add_planning_class(
                sessions, teacher_id=boss, starts_at=MONDAY + timedelta(hours=12), status="archived"
            )
            every = await listing(client, owner)
            assert ids(every) == [str(mine), str(theirs), str(cancelled)]
            assert every["items"][2]["status"] == "cancelled"
            assert ids(await listing(client, owner, mine="true")) == [str(mine)]
            assert ids(await listing(client, owner, teacher=str(prof))) == [
                str(theirs),
                str(cancelled),
            ]
            assert ids(await listing(client, owner, location=str(room))) == [str(mine)]
            level = uuid4()
            async with sessions() as session, session.begin():
                session.add(
                    ClassLevel(id=level, name_fr="Niveau test", position=9, status="active")
                )
                await session.flush()
                (await session.get(ClassSession, theirs)).level_id = level
            assert ids(await listing(client, owner, level=str(level))) == [str(theirs)]
            with_archived = await listing(client, owner, includeArchived="true")
            assert str(archived) in ids(with_archived)

    run(scenario())


def test_pages_through_a_busy_week_without_gaps(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            boss = uuid4()
            owner = teacher_headers(boss, owner=True)
            created = set()
            for index in range(150):
                created.add(
                    str(
                        await add_planning_class(
                            sessions,
                            teacher_id=boss,
                            # Pairs share a start, so the id breaks the tie.
                            starts_at=MONDAY + timedelta(hours=6, minutes=(index // 2) * 5),
                        )
                    )
                )
            seen: list[str] = []
            cursor = None
            pages = 0
            while True:
                params = {"limit": "40"} | ({"cursor": cursor} if cursor else {})
                page = await listing(client, owner, **params)
                seen.extend(ids(page))
                pages += 1
                cursor = page["page"]["nextCursor"]
                if cursor is None:
                    break
            assert pages == 4
            assert len(seen) == len(set(seen)) == 150
            assert set(seen) == created

    run(scenario())


class OneInactiveDirectory:
    """Every teacher is active except ``inactive``."""

    def __init__(self, inactive: UUID) -> None:
        self.inactive = inactive

    async def get_active_teacher_names(self, studio_id, teacher_ids):
        return {tid: f"Teacher {str(tid)[:4]}" for tid in teacher_ids if tid != self.inactive}

    async def get_teacher_display_names(self, studio_id, teacher_ids):
        return await self.get_active_teacher_names(studio_id, teacher_ids)


def test_a_deactivated_teachers_class_is_listed_as_inactive(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            boss, gone = uuid4(), uuid4()
            await add_planning_class(
                sessions, teacher_id=gone, starts_at=MONDAY + timedelta(hours=9)
            )
            await add_planning_class(
                sessions, teacher_id=boss, starts_at=MONDAY + timedelta(hours=10)
            )
            app.dependency_overrides[get_identity_directory] = lambda: OneInactiveDirectory(gone)
            page = await listing(client, teacher_headers(boss, owner=True))
            assert [item["teacherActive"] for item in page["items"]] == [False, True]

    run(scenario())


def test_class_detail_for_owner_and_assigned_professor(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            boss, prof, other = uuid4(), uuid4(), uuid4()
            own = await add_planning_class(
                sessions, teacher_id=prof, starts_at=MONDAY + timedelta(hours=9), status="archived"
            )
            foreign = await add_planning_class(
                sessions, teacher_id=other, starts_at=MONDAY + timedelta(hours=9)
            )
            path = "/api/v1/admin/classes/{}"
            owner_view = await client.get(
                path.format(own), headers=teacher_headers(boss, owner=True)
            )
            assert owner_view.status_code == 200
            assert owner_view.json()["status"] == "archived"
            assert owner_view.json()["teacherActive"] is True
            mine = await client.get(path.format(own), headers=teacher_headers(prof))
            assert mine.status_code == 200
            assert (
                await client.get(path.format(foreign), headers=teacher_headers(prof))
            ).status_code == 403
            assert (
                await client.get(path.format(uuid4()), headers=teacher_headers(boss, owner=True))
            ).status_code == 404

    run(scenario())
