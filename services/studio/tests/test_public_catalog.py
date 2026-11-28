"""Contract tests for public studio content and class discovery."""

import asyncio
from datetime import UTC, datetime, timedelta

import httpx
from fixtures.public_catalog import build_public_catalog_fixture
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from studio.db import get_session
from studio.identity_directory import (
    IdentityDirectoryUnavailable,
    get_identity_directory,
)
from studio.main import app
from studio.models import Studio


class StubTeacherDirectory:
    def __init__(self, names: dict[object, str]) -> None:
        self.names = names

    async def get_teacher_display_names(self, studio_id, teacher_ids):
        return {teacher_id: self.names[teacher_id] for teacher_id in teacher_ids}


class UnavailableTeacherDirectory:
    async def get_teacher_display_names(self, studio_id, teacher_ids):
        raise IdentityDirectoryUnavailable("identity unavailable")


def test_public_catalog_exposes_published_content_only_and_contract_fields() -> None:
    async def run() -> None:
        engine = create_async_engine("sqlite+aiosqlite:///:memory:")
        async with engine.begin() as connection:
            await connection.run_sync(
                lambda sync_connection: Studio.metadata.create_all(sync_connection)
            )
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        now = datetime.now(UTC)
        catalog = build_public_catalog_fixture(now)
        studio_id = catalog.studio.id
        teacher_id = catalog.teacher_id
        class_id = catalog.scheduled_class_id
        async with sessions() as session, session.begin():
            session.add_all(catalog.records)

        async def get_test_session():
            async with sessions() as session:
                yield session

        previous_overrides = app.dependency_overrides.copy()
        app.dependency_overrides[get_session] = get_test_session
        app.dependency_overrides[get_identity_directory] = lambda: StubTeacherDirectory(
            {teacher_id: "Maya Chen"}
        )
        try:
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=app),
                base_url="http://test",
            ) as client:
                profile = await client.get("/api/v1/studio")
                pages = await client.get("/api/v1/pages")
                missing_page = await client.get("/api/v1/pages/not-published")
                news = await client.get("/api/v1/news")
                classes = await client.get(
                    "/api/v1/classes",
                    params={
                        "from": now.isoformat(),
                        "to": (now + timedelta(days=7)).isoformat(),
                    },
                )
                class_detail = await client.get(f"/api/v1/classes/{class_id}")
                app.dependency_overrides[get_identity_directory] = (
                    lambda: UnavailableTeacherDirectory()
                )
                identity_unavailable = await client.get("/api/v1/classes")
            assert profile.status_code == 200
            assert profile.json() == {
                "id": str(studio_id),
                "name": "Iris Yoga",
                "description": "A neighborhood practice.",
                "timezone": "Europe/Paris",
                "currency": "EUR",
                "location": {"city": "Paris"},
                "secondaryLanguageEnabled": True,
            }
            assert pages.status_code == 200, pages.text
            assert len(pages.json()["items"]) == 1
            assert pages.json()["items"][0]["slug"] == "welcome"
            assert "<script" not in pages.json()["items"][0]["body"]["fr"]
            assert missing_page.status_code == 404
            assert missing_page.headers["content-type"].startswith("application/problem+json")
            assert news.status_code == 200
            assert len(news.json()["items"]) == 1
            assert news.json()["items"][0]["title"]["fr"] == "Spring schedule"
            assert classes.status_code == 200
            assert len(classes.json()["items"]) == 1
            class_item = classes.json()["items"][0]
            assert class_item["title"]["fr"] == "Morning flow"
            assert class_item["teacherName"] == "Maya Chen"
            assert class_item["bookedCount"] == 0
            assert class_item["availableCount"] == 12
            assert class_detail.status_code == 200, class_detail.text
            assert class_detail.json()["teacherName"] == "Maya Chen"
            assert identity_unavailable.status_code == 503
        finally:
            app.dependency_overrides.clear()
            app.dependency_overrides.update(previous_overrides)
            await engine.dispose()

    asyncio.run(run())


def test_public_catalog_validates_pagination_and_class_date_range() -> None:
    async def run() -> None:
        previous_overrides = app.dependency_overrides.copy()

        async def unused_session():
            yield None

        app.dependency_overrides[get_session] = unused_session
        try:
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=app),
                base_url="http://test",
            ) as client:
                invalid_limit = await client.get("/api/v1/pages?limit=0")
                invalid_range = await client.get(
                    "/api/v1/classes",
                    params={"from": "2026-10-10T00:00:00Z", "to": "2026-10-09T00:00:00Z"},
                )
        finally:
            app.dependency_overrides.clear()
            app.dependency_overrides.update(previous_overrides)
        assert invalid_limit.status_code == 422, invalid_limit.text
        assert invalid_range.status_code == 422, invalid_range.text

    asyncio.run(run())
