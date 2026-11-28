"""OpenAPI contract tests for public studio, content, and schedule reads (FR-001–FR-003)."""

import asyncio
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime, timedelta
from functools import cache
from pathlib import Path
from typing import Any
from uuid import uuid4

import httpx
import jsonschema
import yaml
from fixtures.public_api import public_api_client
from fixtures.public_catalog import PublicCatalogFixture, build_public_catalog_fixture
from referencing import Registry, Resource
from referencing.jsonschema import DRAFT202012
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from studio.identity_directory import IdentityDirectoryUnavailable, get_identity_directory
from studio.main import app
from studio.models import Studio
from studio.models.content import ContentPage

OPENAPI_PATH = Path(__file__).parents[4] / "contracts" / "openapi.yaml"
OPENAPI_URI = "urn:iris:openapi"
PUBLIC_READS = {
    ("get", "/studio"),
    ("get", "/pages"),
    ("get", "/pages/{slug}"),
    ("get", "/news"),
    ("get", "/classes"),
    ("get", "/classes/{classId}"),
}


@cache
def _openapi() -> dict[str, Any]:
    return yaml.safe_load(OPENAPI_PATH.read_text(encoding="utf-8"))


def _format_checker() -> jsonschema.FormatChecker:
    checker = jsonschema.FormatChecker()

    @checker.checks("date-time", raises=ValueError)
    def is_utc_date_time(value: object) -> bool:
        if not isinstance(value, str):
            return True
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
        return parsed.utcoffset() is not None

    return checker


def assert_matches_contract(method: str, path_template: str, response: httpx.Response) -> None:
    """Assert the status is documented and the body validates against its schema."""
    responses = _openapi()["paths"][path_template][method]["responses"]
    status = str(response.status_code)
    assert status in responses, (
        f"{method.upper()} {path_template} returned undocumented {status}: {response.text}"
    )
    documented = responses[status]
    if "$ref" in documented:
        documented = _openapi()["components"]["responses"][documented["$ref"].rsplit("/", 1)[1]]
    media_type = response.headers["content-type"].split(";", 1)[0]
    assert media_type in documented["content"], (
        f"{method.upper()} {path_template} {status} returned undocumented {media_type}"
    )
    schema = documented["content"][media_type]["schema"]
    registry = Registry().with_resource(
        OPENAPI_URI, Resource.from_contents(_openapi(), default_specification=DRAFT202012)
    )
    validator = jsonschema.Draft202012Validator(
        {"$ref": f"{OPENAPI_URI}{schema['$ref']}"},
        registry=registry,
        format_checker=_format_checker(),
    )
    errors = sorted(validator.iter_errors(response.json()), key=lambda error: error.path)
    assert not errors, "\n".join(
        f"{list(error.absolute_path)}: {error.message}" for error in errors
    )


def _run_with_catalog(
    scenario: Callable[[httpx.AsyncClient, PublicCatalogFixture], Awaitable[None]],
    *extra_records: object,
) -> None:
    async def run() -> None:
        engine = create_async_engine("sqlite+aiosqlite:///:memory:")
        async with engine.begin() as connection:
            await connection.run_sync(Studio.metadata.create_all)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        catalog = build_public_catalog_fixture(datetime.now(UTC))
        async with sessions() as session, session.begin():
            session.add_all([*catalog.records, *extra_records])
        try:
            async with public_api_client(sessions, {catalog.teacher_id: "Maya Chen"}) as client:
                await scenario(client, catalog)
        finally:
            await engine.dispose()

    asyncio.run(run())


def test_public_read_operations_are_unauthenticated_in_the_contract() -> None:
    paths = _openapi()["paths"]
    for method, path in PUBLIC_READS:
        assert paths[path][method].get("security") == [], f"{method} {path} must be public"


def test_successful_public_reads_match_response_schemas() -> None:
    page_without_label = ContentPage(
        id=uuid4(),
        slug="about",
        title="About",
        body="<p>About us</p>",
        navigation_label=None,
        navigation_position=2,
        status="published",
        created_by_user_id=uuid4(),
        updated_by_user_id=uuid4(),
        published_at=datetime.now(UTC),
        version=1,
    )

    async def scenario(client: httpx.AsyncClient, catalog: PublicCatalogFixture) -> None:
        checks = [
            ("/studio", await client.get("/api/v1/studio")),
            ("/pages", await client.get("/api/v1/pages")),
            ("/pages/{slug}", await client.get("/api/v1/pages/welcome")),
            ("/pages/{slug}", await client.get("/api/v1/pages/about")),
            ("/news", await client.get("/api/v1/news")),
            ("/classes", await client.get("/api/v1/classes")),
            (
                "/classes/{classId}",
                await client.get(f"/api/v1/classes/{catalog.scheduled_class_id}"),
            ),
        ]
        for path, response in checks:
            assert response.status_code == 200, f"{path}: {response.text}"
            assert_matches_contract("get", path, response)

    _run_with_catalog(scenario, page_without_label)


def test_public_read_errors_are_documented_problem_responses() -> None:
    async def scenario(client: httpx.AsyncClient, catalog: PublicCatalogFixture) -> None:
        now = datetime.now(UTC)
        checks = [
            ("/pages/{slug}", 404, await client.get("/api/v1/pages/draft-secret")),
            ("/classes/{classId}", 404, await client.get(f"/api/v1/classes/{uuid4()}")),
            ("/classes/{classId}", 422, await client.get("/api/v1/classes/not-a-uuid")),
            ("/pages", 400, await client.get("/api/v1/pages", params={"cursor": "%%%"})),
            ("/news", 400, await client.get("/api/v1/news", params={"cursor": "W10"})),
            ("/classes", 400, await client.get("/api/v1/classes", params={"cursor": "e30"})),
            ("/pages", 422, await client.get("/api/v1/pages", params={"limit": 101})),
            ("/news", 422, await client.get("/api/v1/news", params={"limit": 0})),
            (
                "/classes",
                422,
                await client.get(
                    "/api/v1/classes",
                    params={
                        "from": now.isoformat(),
                        "to": (now - timedelta(days=1)).isoformat(),
                    },
                ),
            ),
            (
                "/classes",
                422,
                await client.get("/api/v1/classes", params={"from": "2026-10-10T08:00:00"}),
            ),
        ]

        class UnavailableDirectory:
            async def get_teacher_display_names(self, studio_id, teacher_ids):
                raise IdentityDirectoryUnavailable("identity unavailable")

        app.dependency_overrides[get_identity_directory] = UnavailableDirectory
        checks.append(("/classes", 503, await client.get("/api/v1/classes")))
        checks.append(
            (
                "/classes/{classId}",
                503,
                await client.get(f"/api/v1/classes/{catalog.scheduled_class_id}"),
            )
        )
        for path, expected_status, response in checks:
            assert response.status_code == expected_status, f"{path}: {response.text}"
            assert_matches_contract("get", path, response)
            assert "Private preview" not in response.text

    _run_with_catalog(scenario)


def test_missing_studio_is_a_documented_not_found() -> None:
    async def run() -> None:
        engine = create_async_engine("sqlite+aiosqlite:///:memory:")
        async with engine.begin() as connection:
            await connection.run_sync(Studio.metadata.create_all)
        try:
            async with public_api_client(async_sessionmaker(engine), {}) as client:
                response = await client.get("/api/v1/studio")
        finally:
            await engine.dispose()
        assert response.status_code == 404
        assert_matches_contract("get", "/studio", response)

    asyncio.run(run())
