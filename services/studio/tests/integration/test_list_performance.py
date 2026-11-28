"""Admin list performance on PostgreSQL (feature 002, T111, FR-028, research §28).

Seeds 10,000 rows per list and asserts that the first page (50 rows) and one filtered search
each answer in under one second, measured around the in-process request. Runs only with
``STUDIO_TEST_POSTGRES_URL``; select with ``-m list_performance``.
"""

import asyncio
import time
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import uuid4

import pytest
from fixtures.booking_api import booking_api, migrated_url
from fixtures.planning import add_planning_class, teacher_headers
from sqlalchemy import insert

from studio.models import Booking, ClassSession, ContentPage, NewsPost

pytestmark = pytest.mark.list_performance

ROWS = 10_000
LIMIT_SECONDS = 1.0


@pytest.fixture
def database_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url("postgresql", tmp_path, monkeypatch)


async def timed_get(client, url: str, headers: dict, params: dict | None = None) -> dict:
    started = time.perf_counter()
    response = await client.get(url, params=params, headers=headers)
    elapsed = time.perf_counter() - started
    assert response.status_code == 200, response.text
    assert elapsed < LIMIT_SECONDS, f"{url} {params} took {elapsed:.2f}s"
    return response.json()


def test_class_list_first_page_and_search(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            boss = uuid4()
            start = datetime.now(UTC) + timedelta(days=1)
            async with sessions() as session, session.begin():
                await session.execute(
                    insert(ClassSession),
                    [
                        {
                            "id": uuid4(),
                            "teacher_user_id": boss,
                            "title": f"Class {index:05d}" if index % 100 else f"Yin {index:05d}",
                            "starts_at": start + timedelta(minutes=index * 30),
                            "ends_at": start + timedelta(minutes=index * 30 + 20),
                            "studio_timezone": "Europe/Paris",
                            "capacity": 10,
                            "price_minor": 0,
                            "status": "scheduled",
                            "series_customized": False,
                            "version": 1,
                            "created_by_user_id": boss,
                        }
                        for index in range(ROWS)
                    ],
                )
            owner = teacher_headers(boss, owner=True)
            window = {
                "from": start.isoformat(),
                "to": (start + timedelta(days=400)).isoformat(),
            }
            page = await timed_get(client, "/api/v1/admin/classes", owner, window)
            assert len(page["items"]) == 50 and page["page"]["nextCursor"]
            found = await timed_get(client, "/api/v1/admin/classes", owner, {**window, "q": "yin"})
            assert len(found["items"]) == 50
            await add_planning_class(sessions, teacher_id=boss, starts_at=start, title="Zzz")

    asyncio.run(scenario())


def test_roster_first_page_and_status_filter(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            boss = uuid4()
            class_id = await add_planning_class(
                sessions,
                teacher_id=boss,
                starts_at=datetime.now(UTC) + timedelta(days=2),
                capacity=ROWS,
            )
            created = datetime.now(UTC) - timedelta(days=1)
            async with sessions() as session, session.begin():
                await session.execute(
                    insert(Booking),
                    [
                        {
                            "id": uuid4(),
                            "class_session_id": class_id,
                            "student_user_id": uuid4(),
                            "status": "attended" if index % 10 == 0 else "confirmed",
                            "price_minor": 0,
                            "currency": "EUR",
                            "settlement_type": "free",
                            "idempotency_key": uuid4().hex,
                            "confirmed_at": created,
                            "version": 1,
                            "created_at": created + timedelta(seconds=index),
                        }
                        for index in range(ROWS)
                    ],
                )
            owner = teacher_headers(boss, owner=True)
            url = f"/api/v1/classes/{class_id}/roster"
            page = await timed_get(client, url, owner)
            assert len(page["attendees"]) == 50 and page["page"]["nextCursor"]
            filtered = await timed_get(client, url, owner, {"status": "attended"})
            assert len(filtered["attendees"]) == 50

    asyncio.run(scenario())


def test_content_lists_first_page_and_search(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            boss = uuid4()
            created = datetime.now(UTC) - timedelta(days=1)
            async with sessions() as session, session.begin():
                await session.execute(
                    insert(ContentPage),
                    [
                        {
                            "id": uuid4(),
                            "slug": f"page-{index:05d}",
                            "title": f"Page {index:05d}" if index % 100 else f"Retreat {index}",
                            "body": "x",
                            "navigation_position": index,
                            "status": "published" if index % 2 else "draft",
                            "created_by_user_id": boss,
                            "updated_by_user_id": boss,
                            "version": 1,
                        }
                        for index in range(ROWS)
                    ],
                )
                await session.execute(
                    insert(NewsPost),
                    [
                        {
                            "id": uuid4(),
                            "title": f"News {index:05d}" if index % 100 else f"Retreat {index}",
                            "body": "x",
                            "status": "published" if index % 2 else "draft",
                            "author_user_id": boss,
                            "version": 1,
                            "created_at": created + timedelta(seconds=index),
                        }
                        for index in range(ROWS)
                    ],
                )
            owner = teacher_headers(boss, owner=True)
            for url in ("/api/v1/admin/pages", "/api/v1/admin/news"):
                page = await timed_get(client, url, owner)
                assert len(page["items"]) == 50 and page["page"]["nextCursor"]
                found = await timed_get(client, url, owner, {"q": "retreat", "status": "draft"})
                assert found["items"]

    asyncio.run(scenario())
