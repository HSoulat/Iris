"""Address search access (feature 011, T036): page editors only, deny by default."""

import asyncio
import functools
from collections.abc import Iterator
from pathlib import Path
from uuid import uuid4

import httpx
import pytest
from fixtures.booking_api import booking_api, migrated_url, student
from fixtures.planning import teacher_headers

from studio.api.geocode import Geocoder, get_geocoder
from studio.main import app

URL = "/api/v1/admin/geocode"


def sync(function):
    @functools.wraps(function)
    def run(*args, **kwargs):
        return asyncio.run(function(*args, **kwargs))

    return run


@pytest.fixture
def database_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url("sqlite", tmp_path, monkeypatch)


@sync
async def test_only_page_editors_may_search(database_url: str) -> None:
    calls: list[httpx.Request] = []

    def upstream(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        return httpx.Response(200, json=[])

    instance = Geocoder(
        base_url="https://geo.example",
        contact="ops@example.test",
        transport=httpx.MockTransport(upstream),
        clock=lambda: 0.0,
        min_interval_seconds=0.0,
    )
    async with booking_api(database_url) as (client, _):
        app.dependency_overrides[get_geocoder] = lambda: instance
        for name, headers, expected in [
            ("signed out", {}, 401),
            ("student", student(uuid4()), 403),
        ]:
            response = await client.get(URL, params={"q": "Lyon"}, headers=headers)
            assert response.status_code == expected, (name, response.text)
        assert calls == []
        for headers in (teacher_headers(uuid4()), teacher_headers(uuid4(), owner=True)):
            response = await client.get(URL, params={"q": "Lyon"}, headers=headers)
            assert response.status_code == 200, response.text
