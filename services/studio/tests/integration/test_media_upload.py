"""Studio image upload (002 T119, FR-030): defensive decoding, WebP variants, no metadata."""

import asyncio
import io
import random
from collections.abc import Iterator
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from fixtures.booking_api import booking_api, migrated_url, student
from fixtures.images import jpeg_rotated_with_gps_and_icc, jpeg_with_gps
from fixtures.planning import teacher_headers
from PIL import Image

from studio.models import MediaAsset
from studio.observability import registry

UPLOAD = "/api/v1/admin/media"
ALT = "Salle de pratique lumineuse"


@pytest.fixture
def database_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url("sqlite", tmp_path, monkeypatch)


def _encode(image: Image.Image, image_format: str, **options) -> bytes:
    buffer = io.BytesIO()
    image.save(buffer, format=image_format, **options)
    return buffer.getvalue()


def wide_png(width: int = 1800, height: int = 900) -> bytes:
    image = Image.new("RGB", (width, height))
    for x in range(0, width, 50):
        image.paste((x % 256, 90, 200 - x % 200), (x, 0, x + 50, height))
    return _encode(image, "PNG")


def noisy_png(side: int = 1000) -> bytes:
    raw = random.Random(7).randbytes(side * side * 3)
    return _encode(Image.frombytes("RGB", (side, side), raw), "PNG")


def rejections(reason: str) -> float:
    return (
        registry.get_sample_value("iris_studio_media_rejections_total", {"reason": reason}) or 0.0
    )


def uploads(outcome: str, reason: str) -> float:
    return (
        registry.get_sample_value(
            "iris_studio_media_uploads_total", {"outcome": outcome, "reason": reason}
        )
        or 0.0
    )


async def upload(client, content: bytes, *, name="photo.png", alt: str | None = ALT, headers=None):
    data = {"altText": alt} if alt is not None else {}
    return await client.post(
        UPLOAD,
        files={"file": (name, content, "application/octet-stream")},
        data=data,
        headers=headers or teacher_headers(uuid4(), owner=True),
    )


async def fetch_image(client, media_id: str, width: int) -> Image.Image:
    response = await client.get(f"/api/v1/media/{media_id}/{width}")
    assert response.status_code == 200, response.text
    image = Image.open(io.BytesIO(response.content))
    image.load()
    return image


def test_owner_and_professor_upload_three_webp_variants(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            professor_id = uuid4()
            response = await upload(client, wide_png(), headers=teacher_headers(professor_id))
            assert response.status_code == 201, response.text
            body = response.json()
            assert body["altText"] == {"fr": ALT, "en": None}
            assert (body["width"], body["height"]) == (1600, 800)
            for width in (480, 960, 1600):
                image = await fetch_image(client, body["id"], width)
                assert image.format == "WEBP"
                assert image.width == width
            async with sessions() as session:
                asset = await session.get(MediaAsset, UUID(body["id"]))
                assert asset.uploaded_by_user_id == professor_id

            owner = await upload(client, wide_png(), alt=ALT)
            assert owner.status_code == 201

    asyncio.run(scenario())


def test_small_source_keeps_its_width_and_exif_gps_is_stripped(database_url: str) -> None:
    source = jpeg_with_gps()
    assert Image.open(io.BytesIO(source)).getexif().get(0x8825)

    async def scenario() -> None:
        async with booking_api(database_url) as (client, _sessions):
            response = await upload(client, source, name="gps.jpg")
            assert response.status_code == 201, response.text
            body = response.json()
            assert (body["width"], body["height"]) == (400, 200)
            for width in (480, 960, 1600):
                image = await fetch_image(client, body["id"], width)
                assert image.width == 400
                assert not image.getexif()
                assert "exif" not in image.info and "xmp" not in image.info

    asyncio.run(scenario())


def test_accepts_jpeg_png_and_webp_up_to_five_megabytes(database_url: str) -> None:
    big = noisy_png()
    assert 2_000_000 < len(big) <= 5 * 1024 * 1024
    webp = _encode(Image.new("RGB", (700, 300), (10, 120, 90)), "WEBP")

    async def scenario() -> None:
        async with booking_api(database_url) as (client, _sessions):
            for content, name in [(big, "n.png"), (webp, "w.webp"), (jpeg_with_gps(), "j.jpg")]:
                response = await upload(client, content, name=name)
                assert response.status_code == 201, (name, response.text)

    asyncio.run(scenario())


def test_oversized_file_is_refused_before_decoding_and_counted(database_url: str) -> None:
    before = rejections("too_large")

    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            response = await upload(client, b"\xff\xd8\xff" + b"\0" * (6 * 1024 * 1024))
            assert response.status_code == 413, response.text
            assert response.json()["code"] == "media.too_large"
            async with sessions() as session:
                assert await session.scalar(MediaAsset.__table__.select().limit(1)) is None

    asyncio.run(scenario())
    assert rejections("too_large") == before + 1


def test_renamed_text_file_is_refused_with_415_and_counted(database_url: str) -> None:
    before = rejections("type")

    async def scenario() -> None:
        async with booking_api(database_url) as (client, _sessions):
            response = await upload(client, b"just some text, not an image", name="cat.jpg")
            assert response.status_code == 415, response.text
            assert response.json()["code"] == "media.type"

    asyncio.run(scenario())
    assert rejections("type") == before + 1


def test_dimensions_above_8000_are_refused_with_422_and_counted(database_url: str) -> None:
    before = rejections("dimensions")
    too_wide = _encode(Image.new("L", (8001, 10)), "PNG")
    too_tall = _encode(Image.new("L", (10, 8001)), "PNG")

    async def scenario() -> None:
        async with booking_api(database_url) as (client, _sessions):
            for content in (too_wide, too_tall):
                response = await upload(client, content)
                assert response.status_code == 422, response.text
                assert response.json()["code"] == "media.dimensions"

    asyncio.run(scenario())
    assert rejections("dimensions") == before + 2


def test_missing_alt_text_is_refused_with_422_and_counted(database_url: str) -> None:
    before = rejections("alt_text")

    async def scenario() -> None:
        async with booking_api(database_url) as (client, _sessions):
            for alt in (None, "   "):
                response = await upload(client, wide_png(), alt=alt)
                assert response.status_code == 422, response.text
                body = response.json()
                assert (body["code"], body["field"]) == ("media.alt_text_required", "altText")

    asyncio.run(scenario())
    assert rejections("alt_text") == before + 2


def test_students_cannot_upload(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, _sessions):
            response = await upload(client, wide_png(), headers=student(uuid4()))
            assert response.status_code == 403

    asyncio.run(scenario())


def test_malformed_multipart_body_is_a_client_error_not_a_server_error(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, _sessions):
            response = await client.post(
                UPLOAD,
                content=b"--nope\r\nthis is not a valid part",
                headers={
                    **teacher_headers(uuid4(), owner=True),
                    "content-type": "multipart/form-data; boundary=wrong",
                },
            )
            assert 400 <= response.status_code < 500, response.text
            assert response.headers["content-type"].startswith("application/problem+json")

    asyncio.run(scenario())


def test_missing_file_part_is_refused_with_422(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, _sessions):
            response = await client.post(
                UPLOAD,
                data={"altText": ALT},
                files={"other": ("x.txt", b"x", "text/plain")},
                headers=teacher_headers(uuid4(), owner=True),
            )
            assert response.status_code == 422, response.text
            body = response.json()
            assert (body["code"], body["field"]) == ("media.file_required", "file")

    asyncio.run(scenario())


def test_authorization_runs_before_the_body_is_parsed_or_capped(database_url: str) -> None:
    before = rejections("too_large")
    huge = b"\xff\xd8\xff" + b"\0" * (6 * 1024 * 1024)

    async def scenario() -> None:
        async with booking_api(database_url) as (client, _sessions):
            for headers in ({}, student(uuid4())):
                big = await client.post(
                    UPLOAD,
                    files={"file": ("p.jpg", huge, "image/jpeg")},
                    data={"altText": ALT},
                    headers=headers,
                )
                assert big.status_code in (401, 403), big.text
                assert big.json().get("code") != "media.too_large"
                malformed = await client.post(
                    UPLOAD,
                    content=b"--nope\r\nbroken",
                    headers={**headers, "content-type": "multipart/form-data; boundary=wrong"},
                )
                assert malformed.status_code in (401, 403), malformed.text
            declared = await client.post(
                UPLOAD,
                content=b"x",
                headers={**student(uuid4()), "content-length": str(10 * 1024 * 1024)},
            )
            assert declared.status_code in (401, 403, 400), declared.text

    asyncio.run(scenario())
    assert rejections("too_large") == before


def test_exif_orientation_is_applied_and_every_metadata_block_is_dropped(
    database_url: str,
) -> None:
    source = jpeg_rotated_with_gps_and_icc()
    probe = Image.open(io.BytesIO(source))
    assert probe.getexif().get(0x0112) == 6 and probe.getexif().get(0x8825)
    assert probe.info.get("icc_profile") and b"xmpmeta" in source

    async def scenario() -> None:
        async with booking_api(database_url) as (client, _sessions):
            response = await upload(client, source, name="sideways.jpg")
            assert response.status_code == 201, response.text
            body = response.json()
            assert (body["width"], body["height"]) == (200, 400)
            for width in (480, 960, 1600):
                image = await fetch_image(client, body["id"], width)
                assert (image.width, image.height) == (200, 400)
                assert not image.getexif()
                assert not {"exif", "xmp", "icc_profile"} & set(image.info)

    asyncio.run(scenario())


def test_truncated_jpeg_and_text_named_png_are_refused(database_url: str) -> None:
    truncated = jpeg_with_gps()[:200]

    async def scenario() -> None:
        async with booking_api(database_url) as (client, _sessions):
            for content, name in [(truncated, "cut.jpg"), (b"hello, not a png", "text.png")]:
                response = await upload(client, content, name=name)
                assert response.status_code == 415, (name, response.text)
                assert response.json()["code"] == "media.type"

    asyncio.run(scenario())


def test_gif_and_svg_are_refused(database_url: str) -> None:
    gif = _encode(Image.new("P", (20, 20)), "GIF")
    svg = b'<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect/></svg>'

    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            for content, name in [(gif, "a.gif"), (svg, "a.svg")]:
                response = await upload(client, content, name=name)
                assert response.status_code == 415, (name, response.text)
                assert response.json()["code"] == "media.type"
            async with sessions() as session:
                assert await session.scalar(MediaAsset.__table__.select().limit(1)) is None

    asyncio.run(scenario())


def test_max_bytes_setting_refuses_1_1_mb_and_accepts_0_9_mb(
    database_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("STUDIO_MEDIA_MAX_BYTES", "1048576")
    too_big = noisy_png(610)
    fits = noisy_png(540)
    assert 1_048_576 < len(too_big) and len(fits) < 1_048_576
    assert len(too_big) > 1_100_000 * 0.99 and len(fits) > 800_000
    before = rejections("too_large")

    async def scenario() -> None:
        async with booking_api(database_url) as (client, _sessions):
            refused = await upload(client, too_big)
            assert refused.status_code == 413, refused.text
            assert refused.json()["code"] == "media.too_large"
            assert "5 MB" not in refused.json()["detail"]
            accepted = await upload(client, fits)
            assert accepted.status_code == 201, accepted.text

    asyncio.run(scenario())
    assert rejections("too_large") == before + 1


def test_upload_counter_counts_type_size_and_dimensions(
    database_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("STUDIO_MEDIA_MAX_BYTES", "1048576")
    before = {
        "type": uploads("rejected", "type"),
        "too_large": uploads("rejected", "too_large"),
        "dimensions": uploads("rejected", "dimensions"),
        "ok": uploads("accepted", "none"),
    }
    too_wide = _encode(Image.new("L", (8001, 10)), "PNG")

    async def scenario() -> None:
        async with booking_api(database_url) as (client, _sessions):
            assert (await upload(client, b"not an image")).status_code == 415
            assert (await upload(client, noisy_png(610))).status_code == 413
            assert (await upload(client, too_wide)).status_code == 422
            assert (await upload(client, wide_png())).status_code == 201

    asyncio.run(scenario())
    assert uploads("rejected", "type") == before["type"] + 1
    assert uploads("rejected", "too_large") == before["too_large"] + 1
    assert uploads("rejected", "dimensions") == before["dimensions"] + 1
    assert uploads("accepted", "none") == before["ok"] + 1
