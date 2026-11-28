"""Address search proxy (feature 011, T034/T036): cache, rate limit, errors, privacy."""

import asyncio
import functools
import logging
from collections.abc import Iterator
from pathlib import Path
from uuid import uuid4

import httpx
import pytest
from fixtures.booking_api import booking_api, migrated_url
from fixtures.planning import teacher_headers

from studio.api.geocode import Geocoder, get_geocoder
from studio.main import app

URL = "/api/v1/admin/geocode"
OWNER = teacher_headers(uuid4(), owner=True)
SECRET_QUERY = "12 rue Secrete Lyon"


def sync(function):
    @functools.wraps(function)
    def run(*args, **kwargs):
        return asyncio.run(function(*args, **kwargs))

    return run


@pytest.fixture
def database_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url("sqlite", tmp_path, monkeypatch)


class Clock:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


class Upstream:
    def __init__(self, status: int = 200, payload=None, error: Exception | None = None) -> None:
        self.requests: list[httpx.Request] = []
        self.status = status
        self.error = error
        self.payload = (
            payload
            if payload is not None
            else [
                {"display_name": f"Place {n}", "lat": "45.75", "lon": "4.85", "extra": 1}
                for n in range(7)
            ]
        )

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if self.error:
            raise self.error
        return httpx.Response(self.status, json=self.payload)


def geocoder(upstream: Upstream, clock: Clock, **kwargs) -> Geocoder:
    options = {"base_url": "https://geo.example", "contact": "ops@example.test"}
    options.update(kwargs)
    return Geocoder(
        transport=httpx.MockTransport(upstream), clock=clock, min_interval_seconds=1.0, **options
    )


async def search(database_url: str, instance: Geocoder, queries: list[tuple[dict, float]]):
    app.dependency_overrides[get_geocoder] = lambda: instance
    results = []
    async with booking_api(database_url) as (client, _):
        app.dependency_overrides[get_geocoder] = lambda: instance
        for params, advance in queries:
            instance.clock.now += advance
            results.append(await client.get(URL, params=params, headers=OWNER))
    return results


@sync
async def test_returns_at_most_five_items_and_identifies_itself(database_url: str) -> None:
    upstream, clock = Upstream(), Clock()
    [response] = await search(database_url, geocoder(upstream, clock), [({"q": "Lyon"}, 0)])
    assert response.status_code == 200, response.text
    items = response.json()["items"]
    assert len(items) == 5
    assert items[0] == {"label": "Place 0", "lat": 45.75, "lon": 4.85}
    sent = upstream.requests[0]
    assert sent.url.params["limit"] == "5"
    assert sent.url.params["q"] == "Lyon"
    assert sent.headers["user-agent"].startswith("Iris/")
    assert "(ops@example.test)" in sent.headers["user-agent"]


@sync
async def test_language_is_forwarded(database_url: str) -> None:
    upstream, clock = Upstream(), Clock()
    await search(database_url, geocoder(upstream, clock), [({"q": "Lyon", "lang": "en"}, 0)])
    assert upstream.requests[0].url.params["accept-language"] == "en"


@sync
async def test_cached_hits_skip_upstream_and_the_limit(database_url: str) -> None:
    upstream, clock = Upstream(), Clock()
    calls = [({"q": "Lyon"}, 0), ({"q": "  lyon "}, 0), ({"q": "LYON"}, 0)]
    responses = await search(database_url, geocoder(upstream, clock), calls)
    assert [r.status_code for r in responses] == [200, 200, 200]
    assert len(upstream.requests) == 1


@sync
async def test_cache_expires_after_24_hours(database_url: str) -> None:
    upstream, clock = Upstream(), Clock()
    responses = await search(
        database_url,
        geocoder(upstream, clock),
        [({"q": "Lyon"}, 0), ({"q": "Lyon"}, 24 * 3600 + 1)],
    )
    assert [r.status_code for r in responses] == [200, 200]
    assert len(upstream.requests) == 2


@sync
async def test_uncached_search_inside_interval_is_rate_limited(database_url: str) -> None:
    upstream, clock = Upstream(), Clock()
    responses = await search(
        database_url,
        geocoder(upstream, clock),
        [({"q": "Lyon"}, 0), ({"q": "Paris"}, 0.5), ({"q": "Paris"}, 0.6)],
    )
    assert [r.status_code for r in responses] == [200, 429, 200]
    assert responses[1].json()["code"] == "geocode.rate_limited"
    assert len(upstream.requests) == 2


@pytest.mark.parametrize("kind", ["unconfigured_url", "unconfigured_contact"])
@sync
async def test_unconfigured_is_unavailable(database_url: str, kind: str) -> None:
    upstream, clock = Upstream(), Clock()
    options = {"base_url": ""} if kind == "unconfigured_url" else {"contact": ""}
    [response] = await search(
        database_url, geocoder(upstream, clock, **options), [({"q": "Lyon"}, 0)]
    )
    assert response.status_code == 503
    assert response.json()["code"] == "geocode.unavailable"
    assert upstream.requests == []


@pytest.mark.parametrize(
    "upstream",
    [
        Upstream(status=500),
        Upstream(status=429),
        Upstream(error=httpx.ConnectTimeout("slow")),
        Upstream(error=httpx.ConnectError("down")),
        Upstream(payload={"not": "a list"}),
    ],
)
@sync
async def test_upstream_failures_are_unavailable_and_not_cached(
    database_url: str, upstream: Upstream
) -> None:
    clock = Clock()
    [response] = await search(database_url, geocoder(upstream, clock), [({"q": "Lyon"}, 0)])
    assert response.status_code == 503
    assert response.json()["code"] == "geocode.unavailable"


@pytest.mark.parametrize("q", ["ab", "x" * 201, ""])
@sync
async def test_query_length_is_validated(database_url: str, q: str) -> None:
    upstream, clock = Upstream(), Clock()
    [response] = await search(database_url, geocoder(upstream, clock), [({"q": q}, 0)])
    assert response.status_code == 422
    assert upstream.requests == []


@sync
async def test_query_text_is_not_logged(database_url: str) -> None:
    records: list[logging.LogRecord] = []

    class Collect(logging.Handler):
        def emit(self, record: logging.LogRecord) -> None:
            records.append(record)

    logger = logging.getLogger("studio.api.geocode")
    handler = Collect(logging.DEBUG)
    logger.addHandler(handler)
    logger.setLevel(logging.DEBUG)
    try:
        failing = geocoder(Upstream(error=httpx.ConnectError(SECRET_QUERY)), Clock())
        app.dependency_overrides[get_geocoder] = lambda: failing
        async with booking_api(database_url) as (client, _):
            # Alembic's logging setup (run by the database fixture) disables known loggers.
            logger.disabled = False
            app.dependency_overrides[get_geocoder] = lambda: failing
            response = await client.get(URL, params={"q": SECRET_QUERY}, headers=OWNER)
        assert response.status_code == 503
    finally:
        logger.removeHandler(handler)
    assert records, "the failure should be logged"
    text = " ".join(f"{r.getMessage()} {r.__dict__}" for r in records)
    assert "Secrete" not in text
