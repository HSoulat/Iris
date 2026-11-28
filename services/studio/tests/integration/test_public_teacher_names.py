"""Public pages show the teacher's public name, never the legal name (FR-016, FR-017).

Only the Identity HTTP boundary is faked: a real ``IdentityDirectory`` talks to a mock
transport that answers like ``GET /api/v1/public/teachers``.
"""

import asyncio
from collections.abc import AsyncIterator
from datetime import UTC, datetime
from functools import cache
from pathlib import Path
from uuid import UUID

import httpx
import jsonschema
import yaml
from fixtures.public_catalog import build_public_catalog_fixture
from referencing import Registry, Resource
from referencing.jsonschema import DRAFT202012
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from studio.db import get_session
from studio.identity_directory import IdentityDirectory, get_identity_directory
from studio.main import app
from studio.models import Studio, TeacherProfile

OPENAPI_PATH = Path(__file__).parents[4] / "contracts" / "openapi.yaml"
PUBLIC_NAME = "Léa M."
LEGAL_NAME = "Léa Martin"
LEGAL_PARTS = ("Martin", "Léa Mar")


@cache
def _openapi() -> dict:
    return yaml.safe_load(OPENAPI_PATH.read_text(encoding="utf-8"))


def _assert_public_teacher_collection(payload: dict) -> None:
    registry = Registry().with_resource(
        "urn:iris:openapi", Resource.from_contents(_openapi(), default_specification=DRAFT202012)
    )
    validator = jsonschema.Draft202012Validator(
        {"$ref": "urn:iris:openapi#/components/schemas/PublicTeacherCollection"},
        registry=registry,
    )
    errors = list(validator.iter_errors(payload))
    assert not errors, [error.message for error in errors]


def _run(scenario) -> None:
    async def run() -> None:
        engine = create_async_engine("sqlite+aiosqlite:///:memory:")
        async with engine.begin() as connection:
            await connection.run_sync(Studio.metadata.create_all)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        catalog = build_public_catalog_fixture(datetime.now(UTC))
        async with sessions() as session, session.begin():
            session.add_all(
                [
                    *catalog.records,
                    TeacherProfile(teacher_user_id=catalog.teacher_id, bio="Yoga", published=True),
                ]
            )

        identity_requests: list[httpx.Request] = []

        def identity(request: httpx.Request) -> httpx.Response:
            identity_requests.append(request)
            ids = request.url.params.get_list("ids")
            payload = {
                "items": [{"id": teacher_id, "displayName": PUBLIC_NAME} for teacher_id in ids]
            }
            _assert_public_teacher_collection(payload)
            return httpx.Response(200, json=payload)

        directory = IdentityDirectory(
            base_url="http://identity.test", transport=httpx.MockTransport(identity)
        )

        async def get_test_session() -> AsyncIterator[AsyncSession]:
            async with sessions() as session:
                yield session

        previous = app.dependency_overrides.copy()
        app.dependency_overrides[get_session] = get_test_session
        app.dependency_overrides[get_identity_directory] = lambda: directory
        try:
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=app), base_url="http://test"
            ) as client:
                await scenario(client, catalog.teacher_id, catalog.scheduled_class_id)
            assert identity_requests
        finally:
            app.dependency_overrides.clear()
            app.dependency_overrides.update(previous)
            await engine.dispose()

    asyncio.run(run())


def _assert_no_legal_name(text: str) -> None:
    for part in (LEGAL_NAME, *LEGAL_PARTS):
        assert part not in text


def test_teachers_list_shows_the_public_name_only() -> None:
    async def scenario(client: httpx.AsyncClient, teacher_id: UUID, _class_id: UUID) -> None:
        response = await client.get("/api/v1/teachers")
        assert response.status_code == 200, response.text
        assert [item["displayName"] for item in response.json()["items"]] == [PUBLIC_NAME]
        _assert_no_legal_name(response.text)

    _run(scenario)


def test_class_list_and_detail_show_the_public_name_only() -> None:
    async def scenario(client: httpx.AsyncClient, teacher_id: UUID, class_id: UUID) -> None:
        listing = await client.get("/api/v1/classes")
        assert listing.status_code == 200, listing.text
        items = listing.json()["items"]
        assert items
        assert {item["teacherName"] for item in items} == {PUBLIC_NAME}
        _assert_no_legal_name(listing.text)

        detail = await client.get(f"/api/v1/classes/{class_id}")
        assert detail.status_code == 200, detail.text
        assert detail.json()["teacherName"] == PUBLIC_NAME
        assert detail.json()["teacherId"] == str(teacher_id)
        _assert_no_legal_name(detail.text)

    _run(scenario)
