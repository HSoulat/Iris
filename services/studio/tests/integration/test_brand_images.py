"""Logo and browser-tab icon uploads (feature 005, FR-022 to FR-024, research §8; T059)."""

import asyncio
import io
import logging
from collections.abc import Iterator
from pathlib import Path
from uuid import uuid4

import pytest
from fixtures import images
from fixtures.appearance import recording_audit
from fixtures.booking_api import booking_api, migrated_url
from fixtures.planning import teacher_headers
from PIL import Image
from sqlalchemy import func, select

from studio.models import BrandAsset

LOGO = "/api/v1/admin/appearance/draft/logo"
ICON = "/api/v1/admin/appearance/draft/icon"


@pytest.fixture(params=["sqlite", "postgresql"])
def database_url(
    request: pytest.FixtureRequest, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> Iterator[str]:
    yield from migrated_url(request.param, tmp_path, monkeypatch)


def run(coroutine) -> None:
    asyncio.run(coroutine)


def match(version: int) -> dict[str, str]:
    return {"If-Match": f'"{version}"'}


async def asset_count(sessions) -> int:
    async with sessions() as session:
        return await session.scalar(select(func.count()).select_from(BrandAsset))


def test_uploads_are_re_encoded_and_stripped(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            owner = teacher_headers(uuid4(), owner=True)
            logo = await client.post(
                LOGO, content=images.transparent_png(), headers=owner | match(1)
            )
            assert logo.status_code == 200, logo.text
            draft = logo.json()["draft"]
            assert (draft["logo"]["width"], draft["logo"]["height"]) == (480, 160)
            served = await client.get(
                f"/api/v1/admin/appearance/assets/{draft['logo']['id']}/default", headers=owner
            )
            assert served.headers["content-type"] == "image/webp"
            image = Image.open(io.BytesIO(served.content))
            assert image.mode == "RGBA"

            gps = await client.post(LOGO, content=images.jpeg_with_gps(), headers=owner | match(2))
            stripped = await client.get(
                f"/api/v1/admin/appearance/assets/{gps.json()['draft']['logo']['id']}/default",
                headers=owner,
            )
            assert dict(Image.open(io.BytesIO(stripped.content)).getexif()) == {}

            icon = await client.post(ICON, content=images.webp_square(), headers=owner | match(3))
            icon_id = icon.json()["draft"]["icon"]["id"]
            assert (
                icon.json()["draft"]["icon"]["width"],
                icon.json()["draft"]["icon"]["height"],
            ) == (192, 192)
            small = await client.get(
                f"/api/v1/admin/appearance/assets/{icon_id}/small", headers=owner
            )
            assert small.headers["content-type"] == "image/png"
            assert Image.open(io.BytesIO(small.content)).size == (32, 32)

    run(scenario())


@pytest.mark.parametrize(
    ("path", "payload", "status", "code"),
    [
        (LOGO, lambda: images.noise_png(2_100_000), 413, "appearance.image_too_large"),
        (ICON, lambda: images.noise_png(1_100_000), 413, "appearance.image_too_large"),
        (LOGO, images.renamed_text, 415, "appearance.image_type"),
        (LOGO, images.svg_logo, 415, "appearance.image_type"),
        (LOGO, images.bomb_header_png, 422, "appearance.image_dimensions"),
        (ICON, images.tiny_png, 422, "appearance.image_dimensions"),
    ],
)
def test_refused_uploads_change_nothing(
    database_url: str, path: str, payload, status: int, code: str, caplog
) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            owner = teacher_headers(uuid4(), owner=True)
            first = await client.post(path, content=images.webp_square(), headers=owner | match(1))
            assert first.status_code == 200
            before = first.json()["draft"]
            # Alembic's fileConfig (run by the migrated fixture) disables existing loggers.
            logging.getLogger("studio.appearance").disabled = False
            with caplog.at_level(logging.INFO, logger="studio.appearance"):
                refused = await client.post(
                    path,
                    content=payload(),
                    headers=owner | match(2) | {"X-Filename": "secret-name.png"},
                )
            assert refused.status_code == status, refused.text
            assert refused.json()["code"] == code
            after = (await client.get("/api/v1/admin/appearance", headers=owner)).json()["draft"]
            assert after["version"] == 2
            assert (after["logo"], after["icon"]) == (before["logo"], before["icon"])
            assert await asset_count(sessions) == 1
            rejected = [r for r in caplog.records if r.getMessage() == "appearance.upload_rejected"]
            assert rejected and rejected[0].code == code
            assert all("secret-name" not in str(vars(record)) for record in caplog.records)

    run(scenario())


def test_stale_upload_and_asset_cleanup(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            owner = teacher_headers(uuid4(), owner=True)
            stale = await client.post(
                LOGO, content=images.transparent_png(), headers=owner | match(5)
            )
            assert stale.status_code == 412
            assert await asset_count(sessions) == 0

            first = await client.post(
                LOGO, content=images.transparent_png(), headers=owner | match(1)
            )
            first_id = first.json()["draft"]["logo"]["id"]
            # Replacing an unpublished logo deletes the old asset.
            await client.post(LOGO, content=images.jpeg_with_gps(), headers=owner | match(2))
            assert await asset_count(sessions) == 1
            with recording_audit():
                await client.post("/api/v1/admin/appearance/publish", headers=owner | match(3))
            published_logo = (await client.get("/api/v1/appearance")).json()["logo"]
            assert published_logo is not None and published_logo["id"] != first_id
            # Removing the draft logo keeps the published one.
            removed = await client.request("DELETE", LOGO, headers=owner | match(4))
            assert removed.json()["draft"]["logo"] is None
            assert await asset_count(sessions) == 1
            public = await client.get(f"/api/v1/appearance/assets/{published_logo['id']}/default")
            assert public.status_code == 200
            assert public.headers["cache-control"] == "public, max-age=31536000, immutable"
            no_small = await client.get(f"/api/v1/appearance/assets/{published_logo['id']}/small")
            assert no_small.status_code == 422

            with recording_audit():
                # Two more publishes rotate the logo out of "previous": it is then deleted.
                await client.post("/api/v1/admin/appearance/publish", headers=owner | match(5))
                assert await asset_count(sessions) == 1
                await client.post("/api/v1/admin/appearance/publish", headers=owner | match(6))
            assert await asset_count(sessions) == 0

    run(scenario())


def test_browser_icon_route(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            owner = teacher_headers(uuid4(), owner=True)
            fallback = await client.get("/api/v1/appearance/icon")
            assert fallback.status_code == 307
            assert fallback.headers["location"] == "/favicon.png"

            await client.post(ICON, content=images.webp_square(), headers=owner | match(1))
            assert (await client.get("/api/v1/appearance/icon")).status_code == 307  # draft only
            with recording_audit():
                await client.post("/api/v1/admin/appearance/publish", headers=owner | match(2))
            icon = await client.get("/api/v1/appearance/icon")
            assert icon.status_code == 200
            assert icon.headers["content-type"] == "image/png"
            assert icon.headers["cache-control"] == "no-cache"
            assert Image.open(io.BytesIO(icon.content)).size == (32, 32)
            again = await client.get(
                "/api/v1/appearance/icon", headers={"If-None-Match": icon.headers["etag"]}
            )
            assert again.status_code == 304
            assert (await client.get("/api/v1/appearance")).json()["hasIcon"] is True

    run(scenario())
