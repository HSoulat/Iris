"""Bilingual content editing round trips (FR-051, FR-052): classes, pages, and news."""

import asyncio
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import uuid4

import pytest
from fixtures.booking_api import booking_api, headers, migrated_url


@pytest.fixture
def database_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url("sqlite", tmp_path, monkeypatch)


def _class_body(**extra: object) -> dict[str, object]:
    start = datetime.now(UTC) + timedelta(days=5)
    return {
        "title": "Vinyasa",
        "startsAt": start.isoformat(),
        "endsAt": (start + timedelta(hours=1)).isoformat(),
        "capacity": 8,
        **extra,
    }


def test_class_english_round_trip_is_optional_and_clearable(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, _):
            owner = headers(uuid4(), roles="owner")
            plain = await client.post("/api/v1/classes", json=_class_body(), headers=owner)
            assert plain.status_code == 201, plain.text
            assert plain.json()["title"] == {"fr": "Vinyasa", "en": None}

            created = await client.post(
                "/api/v1/classes",
                json=_class_body(
                    titleEn="Vinyasa flow", description="Doux", descriptionEn="Gentle"
                ),
                headers=owner,
            )
            assert created.status_code == 201, created.text
            body = created.json()
            assert body["title"] == {"fr": "Vinyasa", "en": "Vinyasa flow"}
            assert body["description"] == {"fr": "Doux", "en": "Gentle"}

            updated = await client.patch(
                f"/api/v1/classes/{body['id']}",
                json={"titleEn": "Flow", "descriptionEn": ""},
                headers={**owner, "If-Match": f'"{body["version"]}"'},
            )
            assert updated.status_code == 200, updated.text
            assert updated.json()["title"]["en"] == "Flow"
            assert updated.json()["description"] == {"fr": "Doux", "en": None}

            cleared = await client.patch(
                f"/api/v1/classes/{body['id']}",
                json={"titleEn": None},
                headers={**owner, "If-Match": f'"{updated.json()["version"]}"'},
            )
            assert cleared.status_code == 200, cleared.text
            assert cleared.json()["title"] == {"fr": "Vinyasa", "en": None}

            public = await client.get("/api/v1/classes")
            assert public.status_code == 200

    asyncio.run(scenario())


def test_class_english_length_limits_match_french(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, _):
            owner = headers(uuid4(), roles="owner")
            for field, limit in (("titleEn", 200), ("descriptionEn", 5000)):
                ok = await client.post(
                    "/api/v1/classes", json=_class_body(**{field: "x" * limit}), headers=owner
                )
                assert ok.status_code == 201, ok.text
                too_long = await client.post(
                    "/api/v1/classes",
                    json=_class_body(**{field: "x" * (limit + 1)}),
                    headers=owner,
                )
                assert too_long.status_code == 422

    asyncio.run(scenario())


def test_page_english_round_trip_publishes_both_languages_together(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, _):
            owner = headers(uuid4(), roles="owner")
            created = await client.post(
                "/api/v1/admin/pages",
                json={
                    "slug": "about",
                    "title": "A propos",
                    "titleEn": "About",
                    "body": "<p>Bonjour</p>",
                    "bodyEn": "<p>Hello</p>",
                    "navigationLabel": "Studio",
                    "navigationLabelEn": "The studio",
                },
                headers=owner,
            )
            assert created.status_code == 201, created.text
            page = created.json()
            assert page["title"] == {"fr": "A propos", "en": "About"}
            assert page["body"] == {"fr": "<p>Bonjour</p>", "en": "<p>Hello</p>"}
            assert page["navigationLabel"] == {"fr": "Studio", "en": "The studio"}
            assert (await client.get("/api/v1/pages/about")).status_code == 404

            published = await client.patch(
                f"/api/v1/admin/pages/{page['id']}",
                json={"status": "published"},
                headers={**owner, "If-Match": f'"{page["version"]}"'},
            )
            assert published.status_code == 200, published.text
            public = (await client.get("/api/v1/pages/about")).json()
            assert public["title"]["en"] == "About"
            assert public["body"]["en"] == "<p>Hello</p>"

            cleared = await client.patch(
                f"/api/v1/admin/pages/{page['id']}",
                json={"titleEn": "", "bodyEn": None},
                headers={**owner, "If-Match": f'"{published.json()["version"]}"'},
            )
            assert cleared.status_code == 200, cleared.text
            assert cleared.json()["title"]["en"] is None
            assert cleared.json()["body"]["en"] is None

            too_long = await client.post(
                "/api/v1/admin/pages",
                json={"slug": "long", "title": "T", "body": "", "titleEn": "x" * 201},
                headers=owner,
            )
            assert too_long.status_code == 422

    asyncio.run(scenario())


def test_news_english_round_trip_is_optional(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, _):
            owner = headers(uuid4(), roles="owner")
            french_only = await client.post(
                "/api/v1/admin/news",
                json={"title": "Nouveau", "body": "<p>Oui</p>"},
                headers=owner,
            )
            assert french_only.status_code == 201, french_only.text
            assert french_only.json()["title"] == {"fr": "Nouveau", "en": None}

            created = await client.post(
                "/api/v1/admin/news",
                json={
                    "title": "Rentrée",
                    "titleEn": "Back to school",
                    "body": "<p>Oui</p>",
                    "bodyEn": "<p>Yes</p>",
                },
                headers=owner,
            )
            assert created.status_code == 201, created.text
            post = created.json()
            assert post["title"] == {"fr": "Rentrée", "en": "Back to school"}
            assert post["body"]["en"] == "<p>Yes</p>"

            updated = await client.patch(
                f"/api/v1/admin/news/{post['id']}",
                json={"titleEn": "Autumn", "status": "published"},
                headers={**owner, "If-Match": f'"{post["version"]}"'},
            )
            assert updated.status_code == 200, updated.text
            assert updated.json()["title"] == {"fr": "Rentrée", "en": "Autumn"}
            listed = (await client.get("/api/v1/news")).json()["items"]
            assert [i["title"]["en"] for i in listed] == ["Autumn"]

            too_long = await client.post(
                "/api/v1/admin/news",
                json={"title": "T", "body": "", "bodyEn": "x" * 100_001},
                headers=owner,
            )
            assert too_long.status_code == 422

    asyncio.run(scenario())
