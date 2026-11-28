"""Admin list search, filters and 50-row cursor pages (feature 002, T110, FR-028).

Pages and news (``GET /admin/pages``, ``/admin/news``), Planning classes (``q`` and
``status``) and the class roster (``status``, cursor) answer in pages of 50.
"""

import asyncio
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import uuid4

import pytest
from fixtures.booking_api import booking_api, migrated_url
from fixtures.planning import add_planning_class, teacher_headers

from studio.models import Booking, ContentPage, NewsPost


@pytest.fixture
def database_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url("sqlite", tmp_path, monkeypatch)


def run(coroutine):
    asyncio.run(coroutine)


async def seed_pages(sessions, owner, count: int, *, prefix: str = "Page") -> None:
    async with sessions() as session, session.begin():
        for index in range(count):
            session.add(
                ContentPage(
                    slug=f"{prefix.lower()}-{index:04d}",
                    title=f"{prefix} {index:04d}",
                    body="x",
                    navigation_position=index,
                    status="published" if index % 2 == 0 else "draft",
                    created_by_user_id=owner,
                    updated_by_user_id=owner,
                )
            )


def test_admin_pages_page_of_50_with_cursor_search_and_status(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            boss = uuid4()
            owner = teacher_headers(boss, owner=True)
            await seed_pages(sessions, boss, 120)
            await seed_pages(sessions, boss, 3, prefix="Yin")
            first = (await client.get("/api/v1/admin/pages", headers=owner)).json()
            assert len(first["items"]) == 50
            assert first["page"]["nextCursor"]
            seen = [item["id"] for item in first["items"]]
            cursor = first["page"]["nextCursor"]
            while cursor:
                page = (
                    await client.get(
                        "/api/v1/admin/pages", params={"cursor": cursor}, headers=owner
                    )
                ).json()
                seen += [item["id"] for item in page["items"]]
                cursor = page["page"]["nextCursor"]
            assert len(seen) == len(set(seen)) == 123
            found = (
                await client.get("/api/v1/admin/pages", params={"q": "yin"}, headers=owner)
            ).json()
            assert [item["title"]["fr"] for item in found["items"]] == [
                "Yin 0000",
                "Yin 0001",
                "Yin 0002",
            ]
            assert found["page"]["nextCursor"] is None
            drafts = (
                await client.get("/api/v1/admin/pages", params={"status": "draft"}, headers=owner)
            ).json()
            assert drafts["items"] and {item["status"] for item in drafts["items"]} == {"draft"}
            # Wildcards in the search text are literal.
            percent = await client.get("/api/v1/admin/pages", params={"q": "%"}, headers=owner)
            assert percent.json()["items"] == []
            bad = await client.get("/api/v1/admin/pages", params={"cursor": "nope"}, headers=owner)
            assert bad.status_code == 400
            assert (
                await client.get("/api/v1/admin/pages", params={"status": "bogus"}, headers=owner)
            ).status_code == 422

    run(scenario())


def test_admin_pages_keep_professor_scope(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            boss, prof = uuid4(), uuid4()
            await seed_pages(sessions, boss, 3, prefix="Owner")
            await seed_pages(sessions, prof, 2, prefix="Mine")
            page = (
                await client.get(
                    "/api/v1/admin/pages", params={"q": "o"}, headers=teacher_headers(prof)
                )
            ).json()
            assert page["items"] == []
            page = (await client.get("/api/v1/admin/pages", headers=teacher_headers(prof))).json()
            assert len(page["items"]) == 2

    run(scenario())


def test_admin_news_pages_newest_first_with_search(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            boss = uuid4()
            owner = teacher_headers(boss, owner=True)
            base = datetime.now(UTC) - timedelta(days=1)
            async with sessions() as session, session.begin():
                for index in range(60):
                    session.add(
                        NewsPost(
                            title=f"Retreat {index:03d}" if index < 5 else f"News {index:03d}",
                            body="x",
                            status="published",
                            author_user_id=boss,
                            created_at=base + timedelta(minutes=index),
                        )
                    )
            first = (await client.get("/api/v1/admin/news", headers=owner)).json()
            assert len(first["items"]) == 50
            assert first["items"][0]["title"]["fr"] == "News 059"
            rest = (
                await client.get(
                    "/api/v1/admin/news",
                    params={"cursor": first["page"]["nextCursor"]},
                    headers=owner,
                )
            ).json()
            assert len(rest["items"]) == 10 and rest["page"]["nextCursor"] is None
            found = (
                await client.get("/api/v1/admin/news", params={"q": "retreat"}, headers=owner)
            ).json()
            assert len(found["items"]) == 5

    run(scenario())


def test_planning_search_and_status_filters(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            boss = uuid4()
            owner = teacher_headers(boss, owner=True)
            monday = (datetime.now(UTC) + timedelta(days=14)).replace(hour=9, minute=0)
            window = {"from": monday.isoformat(), "to": (monday + timedelta(days=7)).isoformat()}
            await add_planning_class(sessions, teacher_id=boss, starts_at=monday, title="Yin Yoga")
            await add_planning_class(
                sessions,
                teacher_id=boss,
                starts_at=monday + timedelta(hours=2),
                title="Vinyasa",
                status="cancelled",
            )
            got = (
                await client.get(
                    "/api/v1/admin/classes", params={**window, "q": "yin"}, headers=owner
                )
            ).json()
            assert [item["title"]["fr"] for item in got["items"]] == ["Yin Yoga"]
            got = (
                await client.get(
                    "/api/v1/admin/classes", params={**window, "status": "cancelled"}, headers=owner
                )
            ).json()
            assert [item["title"]["fr"] for item in got["items"]] == ["Vinyasa"]
            got = (await client.get("/api/v1/admin/classes", params=window, headers=owner)).json()
            assert len(got["items"]) == 2

    run(scenario())


def test_roster_pages_of_50_and_status_filter(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            boss = uuid4()
            owner = teacher_headers(boss, owner=True)
            class_id = await add_planning_class(
                sessions,
                teacher_id=boss,
                starts_at=datetime.now(UTC) + timedelta(days=2),
                capacity=500,
            )
            created = datetime.now(UTC) - timedelta(hours=1)
            async with sessions() as session, session.begin():
                for index in range(70):
                    session.add(
                        Booking(
                            class_session_id=class_id,
                            student_user_id=uuid4(),
                            status="confirmed" if index % 7 else "attended",
                            price_minor=0,
                            currency="EUR",
                            settlement_type="free",
                            confirmed_at=created,
                            idempotency_key=uuid4().hex,
                            created_at=created + timedelta(seconds=index),
                        )
                    )
            url = f"/api/v1/classes/{class_id}/roster"
            first = (await client.get(url, headers=owner)).json()
            assert len(first["attendees"]) == 50
            rest = (
                await client.get(url, params={"cursor": first["page"]["nextCursor"]}, headers=owner)
            ).json()
            assert len(rest["attendees"]) == 20 and rest["page"]["nextCursor"] is None
            attended = (await client.get(url, params={"status": "attended"}, headers=owner)).json()
            assert len(attended["attendees"]) == 10
            assert {a["bookingStatus"] for a in attended["attendees"]} == {"attended"}

    run(scenario())
