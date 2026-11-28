"""Boot fragment and ``studioName`` of the published appearance (feature 007, T051, FR-075-FR-080).

The web nginx includes the fragment into ``index.html`` so the first frame carries the colours,
the studio name, and the language flag. It is public and revalidated on every load.
"""

import asyncio
import json
import re
from collections.abc import Iterator
from pathlib import Path
from uuid import uuid4

import pytest
from fixtures.appearance import recording_audit
from fixtures.booking_api import booking_api, migrated_url
from fixtures.planning import teacher_headers
from sqlalchemy import update

from studio.domain.palette import IRIS_TOKENS
from studio.models import Studio
from studio.observability import registry

FRAGMENT = "/api/v1/appearance/boot-fragment"
APPEARANCE = "/api/v1/appearance"
STUDIO = "/api/v1/admin/studio"
HOSTILE = "</script><script>alert(1)</script> & co"


@pytest.fixture
def database_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url("sqlite", tmp_path, monkeypatch)


def requests(outcome: str) -> float:
    return (
        registry.get_sample_value("iris_studio_boot_fragment_requests_total", {"outcome": outcome})
        or 0.0
    )


def boot_data(html: str) -> dict:
    match = re.search(r'<script type="application/json" id="iris-boot">(.*?)</script>', html, re.S)
    assert match, html
    return json.loads(match.group(1))


async def rename(sessions, name: str) -> None:
    async with sessions() as session, session.begin():
        await session.execute(update(Studio).values(name=name))


def test_fragment_is_public_uncached_and_carries_tokens_and_boot_data(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, _):
            before = requests("ok")
            response = await client.get(FRAGMENT)
            assert response.status_code == 200
            assert response.headers["content-type"].startswith("text/html")
            assert response.headers["cache-control"] == "no-cache"
            html = response.text
            assert "<style" in html
            for theme in ("light", "dark"):
                for name, value in IRIS_TOKENS[theme].items():
                    assert f"--color-{name}: {value};" in html
            assert boot_data(html) == {
                "studioName": "Iris",
                "secondaryLanguageEnabled": True,
                "version": 0,
            }
            assert requests("ok") == before + 1

    asyncio.run(scenario())


def test_fragment_escapes_the_studio_name(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            await rename(sessions, HOSTILE)
            html = (await client.get(FRAGMENT)).text
            assert "</script><script>alert(1)" not in html
            assert html.count("</script>") == 1
            assert "<script>" not in html
            assert "\\u003c/script\\u003e\\u003cscript\\u003ealert(1)" in html
            assert "\\u0026 co" in html
            assert boot_data(html)["studioName"] == HOSTILE

    asyncio.run(scenario())


def test_fragment_carries_the_language_flag(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            async with sessions() as session, session.begin():
                await session.execute(update(Studio).values(secondary_language_enabled=False))
            assert boot_data((await client.get(FRAGMENT)).text)["secondaryLanguageEnabled"] is False

    asyncio.run(scenario())


def test_appearance_has_the_studio_name_and_the_etag_follows_it(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            owner = teacher_headers(uuid4(), owner=True)
            first = await client.get(APPEARANCE)
            assert first.json()["studioName"] == "Iris"
            etag = first.headers["etag"]
            await rename(sessions, "Studio Lune")
            second = await client.get(APPEARANCE)
            assert second.json()["studioName"] == "Studio Lune"
            assert second.headers["etag"] != etag
            stale = await client.get(APPEARANCE, headers={"If-None-Match": etag})
            assert stale.status_code == 200
            cached = await client.get(APPEARANCE, headers={"If-None-Match": second.headers["etag"]})
            assert cached.status_code == 304
            # The language flag still changes the tag.
            with recording_audit():
                await client.patch(STUDIO, json={"secondaryLanguageEnabled": False}, headers=owner)
            assert (await client.get(APPEARANCE)).headers["etag"] != second.headers["etag"]

    asyncio.run(scenario())
