"""Public catalog reads against the Alembic-migrated studio schema (FR-001–FR-003).

Runs on a migrated SQLite file by default. Set ``STUDIO_TEST_POSTGRES_URL`` to a disposable
``postgresql+asyncpg://`` database to run the same cases on PostgreSQL; the schema is
downgraded to base before and after each case, so never point it at shared data.
"""

import asyncio
import os
from collections.abc import Awaitable, Callable, Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import uuid4

import httpx
import pytest
from alembic import command
from alembic.config import Config
from fixtures.public_api import public_api_client
from fixtures.public_catalog import (
    PublicCatalogFixture,
    add_catalog_records,
    build_public_catalog_fixture,
)
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from studio.models.class_session import ClassSession
from studio.models.content import ContentPage, NewsPost

ALEMBIC_INI = Path(__file__).parents[2] / "alembic.ini"
POSTGRES_URL = os.environ.get("STUDIO_TEST_POSTGRES_URL")


@pytest.fixture(params=["sqlite", "postgresql"])
def migrated_database_url(
    request: pytest.FixtureRequest, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> Iterator[str]:
    """Yield a database URL whose schema was created by running every migration."""
    if request.param == "postgresql":
        if not POSTGRES_URL:
            pytest.skip("STUDIO_TEST_POSTGRES_URL is not set")
        database_url = POSTGRES_URL
    else:
        database_url = f"sqlite+aiosqlite:///{tmp_path / 'studio.sqlite'}"
    monkeypatch.setenv("STUDIO_DATABASE_URL", database_url)
    config = Config(str(ALEMBIC_INI))
    command.downgrade(config, "base")
    command.upgrade(config, "heads")
    yield database_url
    command.downgrade(config, "base")


def _class(teacher_id, starts_at: datetime, **overrides) -> ClassSession:
    values = {
        "id": uuid4(),
        "teacher_user_id": teacher_id,
        "title": "Flow",
        "starts_at": starts_at,
        "ends_at": starts_at + timedelta(hours=1),
        "studio_timezone": "Europe/Paris",
        "capacity": 10,
        "status": "scheduled",
        "version": 1,
        "created_by_user_id": uuid4(),
    }
    return ClassSession(**(values | overrides))


def _page(slug: str, position: int, status: str = "published") -> ContentPage:
    return ContentPage(
        id=uuid4(),
        slug=slug,
        title=slug.title(),
        body=f"<p>{slug}</p>",
        navigation_position=position,
        status=status,
        created_by_user_id=uuid4(),
        updated_by_user_id=uuid4(),
        published_at=datetime.now(UTC) if status == "published" else None,
        version=1,
    )


def _news(title: str, published_at: datetime | None, status: str = "published") -> NewsPost:
    return NewsPost(
        id=uuid4(),
        title=title,
        body=f"<p>{title}</p>",
        status=status,
        author_user_id=uuid4(),
        published_at=published_at,
        version=1,
    )


def _run(
    database_url: str,
    scenario: Callable[[httpx.AsyncClient, PublicCatalogFixture, datetime], Awaitable[None]],
    extra_records: Callable[[PublicCatalogFixture, datetime], list[object]] = lambda *_: [],
) -> None:
    async def run() -> None:
        engine = create_async_engine(database_url)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        now = datetime.now(UTC).replace(microsecond=0)
        catalog = build_public_catalog_fixture(now)
        try:
            async with sessions() as session, session.begin():
                await add_catalog_records(session, [*catalog.records, *extra_records(catalog, now)])
            async with public_api_client(sessions, {catalog.teacher_id: "Maya Chen"}) as client:
                await scenario(client, catalog, now)
        finally:
            await engine.dispose()

    asyncio.run(run())


async def _collect(client: httpx.AsyncClient, path: str, **params: object) -> list[dict]:
    items: list[dict] = []
    cursor = None
    while True:
        query = {**params, **({"cursor": cursor} if cursor else {})}
        response = await client.get(path, params=query)
        assert response.status_code == 200, response.text
        body = response.json()
        items.extend(body["items"])
        cursor = body["page"]["nextCursor"]
        if cursor is None:
            return items


def test_public_reads_expose_only_published_and_upcoming_scheduled_records(
    migrated_database_url: str,
) -> None:
    def extra(catalog: PublicCatalogFixture, now: datetime) -> list[object]:
        return [
            _page("old-page", 3, status="archived"),
            _news("Old news", now - timedelta(days=30), status="archived"),
            _class(catalog.teacher_id, now - timedelta(days=1), title="Yesterday"),
            _class(catalog.teacher_id, now + timedelta(days=3), title="Done", status="completed"),
            _class(catalog.teacher_id, now + timedelta(days=4), title="Gone", status="archived"),
            _class(catalog.teacher_id, now + timedelta(days=20), title="Far future"),
        ]

    async def scenario(
        client: httpx.AsyncClient, catalog: PublicCatalogFixture, now: datetime
    ) -> None:
        studio = (await client.get("/api/v1/studio")).json()
        pages = await _collect(client, "/api/v1/pages")
        news = await _collect(client, "/api/v1/news")
        week = await _collect(
            client,
            "/api/v1/classes",
            **{"from": now.isoformat(), "to": (now + timedelta(days=7)).isoformat()},
        )
        upcoming = await _collect(client, "/api/v1/classes", **{"from": now.isoformat()})
        hidden_page = await client.get("/api/v1/pages/old-page")
        cancelled = [r for r in catalog.records if getattr(r, "status", None) == "cancelled"][0]
        cancelled_detail = await client.get(f"/api/v1/classes/{cancelled.id}")

        assert studio["name"] == "Iris Yoga"
        assert [page["slug"] for page in pages] == ["welcome"]
        assert [post["title"]["fr"] for post in news] == ["Spring schedule"]
        assert [item["title"]["fr"] for item in week] == ["Morning flow"]
        assert [item["title"]["fr"] for item in upcoming] == ["Morning flow", "Far future"]
        detail = week[0]
        assert detail["teacherName"] == "Maya Chen"
        assert detail["location"] == "Main room"
        assert detail["timezone"] == "Europe/Paris"
        assert (detail["capacity"], detail["availableCount"]) == (12, 12)
        assert detail["startsAt"] == (now + timedelta(days=1)).isoformat().replace("+00:00", "Z")
        assert hidden_page.status_code == 404
        assert cancelled_detail.status_code == 404

    _run(migrated_database_url, scenario, extra)


def test_keyset_pagination_returns_every_record_once_in_stable_order(
    migrated_database_url: str,
) -> None:
    def extra(catalog: PublicCatalogFixture, now: datetime) -> list[object]:
        same_start = now + timedelta(days=2)
        return [
            *(_page(f"page-{index}", 5) for index in range(5)),
            *(_news(f"Tied {index}", now - timedelta(hours=1)) for index in range(5)),
            *(_class(catalog.teacher_id, same_start, title=f"Tied {index}") for index in range(5)),
        ]

    async def scenario(
        client: httpx.AsyncClient, catalog: PublicCatalogFixture, now: datetime
    ) -> None:
        pages = await _collect(client, "/api/v1/pages", limit=2)
        news = await _collect(client, "/api/v1/news", limit=2)
        classes = await _collect(client, "/api/v1/classes", limit=2, **{"from": now.isoformat()})

        assert [page["slug"] for page in pages] == [
            "welcome",
            *(f"page-{index}" for index in range(5)),
        ]
        assert len({post["id"] for post in news}) == len(news) == 6
        assert news[0]["title"]["fr"] == "Spring schedule"
        tied_news = news[1:]
        assert [post["id"] for post in tied_news] == sorted(
            (post["id"] for post in tied_news), reverse=True
        )
        assert len({item["id"] for item in classes}) == len(classes) == 6
        tied_classes = classes[1:]
        assert [item["id"] for item in tied_classes] == sorted(item["id"] for item in tied_classes)

    _run(migrated_database_url, scenario, extra)


@pytest.mark.parametrize(
    "invalid_record",
    [
        pytest.param(lambda now: _class(uuid4(), now, ends_at=now), id="class-ends-at-start"),
        pytest.param(lambda now: _class(uuid4(), now, capacity=0), id="class-zero-capacity"),
        pytest.param(lambda now: _class(uuid4(), now, status="draft"), id="class-bad-status"),
        pytest.param(lambda now: _page("welcome", 9), id="duplicate-page-slug"),
        pytest.param(lambda now: _news("Bad", now, status="live"), id="news-bad-status"),
    ],
)
def test_migrated_schema_rejects_invalid_public_catalog_records(
    migrated_database_url: str, invalid_record: Callable[[datetime], object]
) -> None:
    async def run() -> None:
        engine = create_async_engine(migrated_database_url)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        try:
            async with sessions() as session, session.begin():
                session.add(_page("welcome", 1))
            with pytest.raises(IntegrityError):
                async with sessions() as session, session.begin():
                    session.add(invalid_record(datetime.now(UTC)))
        finally:
            await engine.dispose()

    asyncio.run(run())


def test_class_filters_and_localized_fields(migrated_database_url: str) -> None:
    """Filters ``teacher``, ``level``, ``time`` (studio-local) and the FR-014 fields (US2)."""
    from zoneinfo import ZoneInfo

    from studio.models.class_level import ALL_LEVELS_ID

    paris = ZoneInfo("Europe/Paris")
    other_teacher = uuid4()

    def local(days: int, hour: int) -> datetime:
        day = (datetime.now(paris) + timedelta(days=days)).date()
        return datetime(day.year, day.month, day.day, hour, 0, tzinfo=paris).astimezone(UTC)

    def extra(catalog: PublicCatalogFixture, now: datetime) -> list[object]:
        from studio.models import ClassLevel

        beginner = ClassLevel(id=uuid4(), name_fr="Doux", name_en="Gentle", position=9)
        return [
            beginner,
            _class(catalog.teacher_id, local(2, 7), title="Aube", level_id=beginner.id),
            _class(
                catalog.teacher_id,
                local(2, 12),
                title="Midi",
                title_en="Noon",
                description="Pause",
                description_en="Break",
                price_minor=1500,
            ),
            _class(other_teacher, local(2, 18), title="Soir", level_id=beginner.id),
            _class(other_teacher, local(2, 17), title="Fin d'après-midi"),
        ]

    async def scenario(
        client: httpx.AsyncClient, catalog: PublicCatalogFixture, now: datetime
    ) -> None:
        # Day +2 only: the shared fixture's class starts at "now + 1 day", whatever the hour.
        window = {"from": local(2, 0).isoformat(), "to": local(3, 0).isoformat()}

        async def titles(**params: object) -> list[str]:
            items = await _collect(client, "/api/v1/classes", **window, **params)
            return [item["title"]["fr"] for item in items]

        assert await titles(time="morning") == ["Aube"]
        assert await titles(time="afternoon") == ["Midi", "Fin d'après-midi"]
        assert await titles(time="evening") == ["Soir"]
        assert await titles(teacher=str(other_teacher)) == ["Fin d'après-midi", "Soir"]
        levels = await _collect(client, "/api/v1/classes", **window, time="evening")
        level_id = levels[0]["level"]["id"]
        assert await titles(level=level_id) == ["Aube", "Soir"]
        assert await titles(level=level_id, time="evening", limit=1) == ["Soir"]
        assert (await client.get("/api/v1/classes", params={"time": "night"})).status_code == 422

        noon = [
            i
            for i in await _collect(client, "/api/v1/classes", **window)
            if i["title"]["fr"] == "Midi"
        ][0]
        assert noon["title"] == {"fr": "Midi", "en": "Noon"}
        assert noon["description"] == {"fr": "Pause", "en": "Break"}
        assert noon["level"] == {
            "id": str(ALL_LEVELS_ID),
            "name": {"fr": "Tous niveaux", "en": "All levels"},
        }
        assert noon["priceMinor"] == 1500
        assert noon["availableCount"] == 10
        assert noon["passEligible"] is True

    teachers = {other_teacher: "Léa Martin"}

    async def run() -> None:
        engine = create_async_engine(migrated_database_url)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        now = datetime.now(UTC).replace(microsecond=0)
        catalog = build_public_catalog_fixture(now)
        try:
            async with sessions() as session, session.begin():
                await add_catalog_records(session, [*catalog.records, *extra(catalog, now)])
            names = {catalog.teacher_id: "Maya Chen", **teachers}
            async with public_api_client(sessions, names) as client:
                await scenario(client, catalog, now)
        finally:
            await engine.dispose()

    asyncio.run(run())


def test_pages_and_news_expose_localized_english_fields(migrated_database_url: str) -> None:
    """English is optional per field; a missing version reads as ``en: null`` (FR-051)."""

    def extra(catalog: PublicCatalogFixture, now: datetime) -> list[object]:
        bilingual_page = _page("bilingual", 90)
        bilingual_page.title_en = "Bilingual"
        bilingual_page.body_en = "<p>Hello</p>"
        bilingual_page.navigation_label = "Bilingue"
        bilingual_page.navigation_label_en = "Both"
        french_page = _page("francais", 91)
        post = _news("Bilingue", now - timedelta(days=1))
        post.title_en = "Both languages"
        post.body_en = "<p>Hello</p>"
        return [bilingual_page, french_page, post, _news("Seulement", now - timedelta(hours=1))]

    async def scenario(
        client: httpx.AsyncClient, catalog: PublicCatalogFixture, now: datetime
    ) -> None:
        pages = {p["slug"]: p for p in await _collect(client, "/api/v1/pages")}
        assert pages["bilingual"]["title"] == {"fr": "Bilingual", "en": "Bilingual"}
        assert pages["bilingual"]["body"]["en"] == "<p>Hello</p>"
        assert pages["bilingual"]["navigationLabel"] == {"fr": "Bilingue", "en": "Both"}
        assert pages["francais"]["title"] == {"fr": "Francais", "en": None}
        assert pages["francais"]["body"]["en"] is None

        news = {n["title"]["fr"]: n for n in await _collect(client, "/api/v1/news")}
        assert news["Bilingue"]["title"] == {"fr": "Bilingue", "en": "Both languages"}
        assert news["Bilingue"]["body"]["en"] == "<p>Hello</p>"
        assert news["Seulement"]["title"]["en"] is None
        assert news["Seulement"]["body"]["en"] is None

    _run(migrated_database_url, scenario, extra)
