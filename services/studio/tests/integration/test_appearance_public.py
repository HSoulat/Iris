"""Public appearance reads (feature 005, T008, T042): published only, revalidated every load."""

import asyncio
from collections.abc import Iterator
from pathlib import Path
from uuid import uuid4

import pytest
from fixtures.appearance import add_page, add_standard_pages, recording_audit
from fixtures.booking_api import booking_api, migrated_url, student
from fixtures.planning import teacher_headers

from studio.domain.palette import IRIS_TOKENS, ROLE_NAMES, TOKEN_NAMES, preset_tokens

SECTIONS = ["next_class", "upcoming_classes", "teachers", "news", "practical_info", "pricing"]


@pytest.fixture(params=["sqlite", "postgresql"])
def database_url(
    request: pytest.FixtureRequest, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> Iterator[str]:
    yield from migrated_url(request.param, tmp_path, monkeypatch)


def _base(tokens: dict) -> dict:
    """The 005 tokens without the 007 colour roles (those depend on the colour settings)."""
    return {
        theme: {k: v for k, v in values.items() if k not in ROLE_NAMES}
        for theme, values in tokens.items()
    }


def run(coroutine) -> None:
    asyncio.run(coroutine)


def _route(name: str, visible: bool = True) -> dict:
    return {"kind": "route", "id": name, "visible": visible}


def _page(page_id, visible: bool = True) -> dict:
    return {"kind": "page", "id": str(page_id), "visible": visible}


def _key(entry: dict) -> str:
    """``home`` for a route, ``page:<id>`` for a page (a compact way to compare menus)."""
    return entry["id"] if entry["kind"] == "route" else f"{entry['kind']}:{entry['id']}"


def _sections(*hidden: str) -> list[dict]:
    return [{"key": key, "visible": key not in hidden} for key in SECTIONS]


async def _save_and_publish(client, owner, body: dict) -> dict:
    editor = await client.get("/api/v1/admin/appearance", headers=owner)
    version = editor.json()["draft"]["version"]
    saved = await client.put(
        "/api/v1/admin/appearance/draft", json=body, headers=owner | {"If-Match": f'"{version}"'}
    )
    assert saved.status_code == 200, saved.text
    published = await client.post(
        "/api/v1/admin/appearance/publish",
        headers=owner | {"If-Match": saved.headers["ETag"]},
    )
    assert published.status_code == 200, published.text
    return published.json()


def test_nothing_published_serves_the_iris_default(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            pages = await add_standard_pages(sessions)
            response = await client.get("/api/v1/appearance")
            assert response.status_code == 200
            assert response.headers["cache-control"] == "no-cache"
            assert response.headers["etag"].startswith('"0-1-')
            body = response.json()
            assert body["isDefault"] is True
            assert body["version"] == 0
            assert _base(body["tokens"]) == _base(IRIS_TOKENS)
            assert [_key(entry) for entry in body["menu"]] == [
                "home",
                "schedule",
                "teachers",
                "news",
                "pricing",
                f"page:{pages['tarifs']}",
                f"page:{pages['studio']}",
            ]
            assert body["menu"][5]["page"]["label"] == {"fr": "Tarifs", "en": None}
            assert [entry["key"] for entry in body["homeSections"]] == SECTIONS
            assert body["logo"] is None
            assert body["hasIcon"] is False

            sheet = await client.get("/api/v1/appearance.css")
            assert sheet.status_code == 200
            assert sheet.headers["content-type"].startswith("text/css")
            assert sheet.headers["cache-control"] == "no-cache"
            assert sheet.text.strip() == "/* iris default */"

    run(scenario())


def test_published_appearance_is_revalidated_on_every_load(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            await add_standard_pages(sessions)
            owner = teacher_headers(uuid4(), owner=True)
            visitor = student(uuid4())
            with recording_audit():
                await _save_and_publish(
                    client,
                    owner,
                    {
                        "palette": {"kind": "preset", "presetId": "ocean"},
                        "menu": [_route("home"), _route("schedule")],
                        "homeSections": _sections(),
                    },
                )

                first = await client.get("/api/v1/appearance", headers=visitor)
                assert first.headers["etag"].startswith('"1-1-')
                assert _base(first.json()["tokens"]) == _base(preset_tokens("ocean"))
                assert first.json()["isDefault"] is False
                same = await client.get(
                    "/api/v1/appearance", headers={"If-None-Match": first.headers["etag"]}
                )
                assert same.status_code == 304
                assert same.content == b""

                sheet = await client.get("/api/v1/appearance.css")
                assert sheet.headers["etag"] == '"1"'
                css = sheet.text
                assert css.startswith("/* Published studio appearance")
                assert "@media screen {" in css
                for selector in (":root.light {", ":root.dark {", ":root:not(.light):not(.dark) {"):
                    assert selector in css
                assert "@media (prefers-color-scheme: dark)" in css
                ocean = preset_tokens("ocean")
                light_block = css[css.index(":root.light {") : css.index(":root.dark {")]
                dark_block = css[css.index(":root.dark {") :]
                for name in TOKEN_NAMES:
                    assert f"--color-{name}: {ocean['light'][name]};" in light_block
                    assert f"--color-{name}: {ocean['dark'][name]};" in dark_block
                not_modified = await client.get(
                    "/api/v1/appearance.css", headers={"If-None-Match": '"1"'}
                )
                assert not_modified.status_code == 304

                # The very next load after another publish shows it (FR-027).
                await _save_and_publish(
                    client,
                    owner,
                    {
                        "palette": {"kind": "preset", "presetId": "slate"},
                        "menu": [_route("home"), _route("schedule")],
                        "homeSections": _sections(),
                    },
                )
                after = await client.get(
                    "/api/v1/appearance", headers={"If-None-Match": first.headers["etag"]}
                )
                assert after.status_code == 200
                assert _base(after.json()["tokens"]) == _base(preset_tokens("slate"))
                sheet = await client.get("/api/v1/appearance.css", headers={"If-None-Match": '"1"'})
                assert sheet.status_code == 200
                assert preset_tokens("slate")["light"]["primary"] in sheet.text

    run(scenario())


def test_an_unpublished_draft_never_reaches_visitors(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            owner = teacher_headers(uuid4(), owner=True)
            saved = await client.put(
                "/api/v1/admin/appearance/draft",
                json={
                    "palette": {"kind": "custom", "main": "#123456", "accent": "#8a5a00"},
                    "menu": [_route("home"), _route("schedule"), _route("news", False)],
                    "homeSections": _sections("news"),
                },
                headers=owner | {"If-Match": '"1"'},
            )
            assert saved.status_code == 200, saved.text
            for headers in ({}, student(uuid4())):
                body = (await client.get("/api/v1/appearance", headers=headers)).json()
                assert body["isDefault"] is True
                assert _base(body["tokens"]) == _base(IRIS_TOKENS)
                assert "news" in [_key(entry) for entry in body["menu"]]
                sheet = await client.get("/api/v1/appearance.css", headers=headers)
                assert "#123456" not in sheet.text

    run(scenario())


def test_published_menu_lists_visible_entries_and_follows_pages(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            pages = await add_standard_pages(sessions)
            owner = teacher_headers(uuid4(), owner=True)
            tarifs = f"page:{pages['tarifs']}"
            studio = f"page:{pages['studio']}"
            with recording_audit():
                await _save_and_publish(
                    client,
                    owner,
                    {
                        "palette": {"kind": "preset", "presetId": "iris"},
                        "menu": [
                            _route("home"),
                            _route("schedule"),
                            _page(pages["tarifs"]),
                            _route("teachers"),
                            _route("news", False),
                            _page(pages["studio"]),
                        ],
                        "homeSections": _sections(),
                    },
                )
            keys = [_key(e) for e in (await client.get("/api/v1/appearance")).json()["menu"]]
            assert keys == ["home", "schedule", tarifs, "teachers", "pricing", studio]

            # A newly published page appears visible at the end, with no appearance write.
            workshops = await add_page(sessions, "ateliers", "Ateliers", position=0)
            keys = [_key(e) for e in (await client.get("/api/v1/appearance")).json()["menu"]]
            assert keys[-1] == f"page:{workshops}"

            # Archiving a page removes it and keeps the others' order.
            from sqlalchemy import update

            from studio.models import ContentPage

            async with sessions() as session, session.begin():
                await session.execute(
                    update(ContentPage)
                    .where(ContentPage.id == pages["tarifs"])
                    .values(status="archived")
                )
            keys = [_key(e) for e in (await client.get("/api/v1/appearance")).json()["menu"]]
            assert keys == ["home", "schedule", "teachers", "pricing", studio, f"page:{workshops}"]

            # Hiding only changes the menu: the hidden page and News stay reachable.
            reachable = await client.get("/api/v1/pages/le-studio")
            assert reachable.status_code == 200

    run(scenario())


def test_the_published_payload_always_has_the_header_and_footer_fields(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            pages = await add_standard_pages(sessions)
            owner = teacher_headers(uuid4(), owner=True)
            default = (await client.get("/api/v1/appearance")).json()
            assert default["announcement"] is None and default["footer"] is None
            assert all(entry["label"] is None for entry in default["menu"])
            assert all(
                entry["locked"] is (entry["id"] in ("home", "schedule"))
                for entry in default["menu"][:4]
            )

            external = {
                "kind": "external",
                "id": "6f1f1c9e-5b0e-4a5e-9f55-0a1b2c3d4e5f",
                "url": "mailto:hello@example.org",
                "visible": True,
                "label": {"fr": "Écrire", "en": "Write"},
            }
            with recording_audit():
                await _save_and_publish(
                    client,
                    owner,
                    {
                        "palette": {"kind": "preset", "presetId": "iris"},
                        "menu": [
                            _route("home"),
                            _route("schedule"),
                            _page(pages["tarifs"]),
                            external,
                        ],
                        "homeSections": _sections(),
                    },
                )
            body = (await client.get("/api/v1/appearance")).json()
            assert body["isDefault"] is False
            assert body["announcement"] is None and body["footer"] is None
            link = next(entry for entry in body["menu"] if entry["kind"] == "external")
            assert (link["url"], link["label"], link["locked"]) == (
                "mailto:hello@example.org",
                {"fr": "Écrire", "en": "Write"},
                False,
            )
            tarifs = next(entry for entry in body["menu"] if entry["kind"] == "page")
            assert tarifs["page"]["slug"] == "tarifs" and "url" not in tarifs

    run(scenario())


def test_disabled_social_links_are_left_out_of_the_public_read(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, _sessions):
            owner = teacher_headers(uuid4(), owner=True)
            social = [
                {"network": "instagram", "url": "https://a.example/i", "enabled": False},
                {"network": "facebook", "url": "https://a.example/f", "enabled": True},
                {"network": "youtube", "url": "https://a.example/y"},
            ]
            with recording_audit():
                await _save_and_publish(
                    client,
                    owner,
                    {
                        "palette": {"kind": "preset", "presetId": "iris"},
                        "menu": [_route("home"), _route("schedule")],
                        "homeSections": _sections(),
                        "footer": {"text": None, "columns": [], "social": social},
                    },
                )
            public = (await client.get("/api/v1/appearance")).json()
            assert [i["network"] for i in public["footer"]["social"]] == ["facebook", "youtube"]
            admin = (await client.get("/api/v1/admin/appearance", headers=owner)).json()
            assert admin["draft"]["footer"]["social"] == social

    run(scenario())


def test_a_draft_save_with_the_005_menu_shape_is_refused(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, _sessions):
            owner = teacher_headers(uuid4(), owner=True)
            refused = await client.put(
                "/api/v1/admin/appearance/draft",
                json={
                    "palette": {"kind": "preset", "presetId": "iris"},
                    "menu": [{"key": "home", "visible": True}],
                    "homeSections": _sections(),
                },
                headers=owner | {"If-Match": '"1"'},
            )
            assert refused.status_code == 422
            assert (refused.json()["code"], refused.json()["field"]) == (
                "appearance.menu_invalid",
                "menu[0]",
            )
            assert (await client.get("/api/v1/appearance")).json()["isDefault"] is True

    run(scenario())
