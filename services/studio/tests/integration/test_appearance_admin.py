"""The owner's Appearance editor (feature 005): draft, publish, contrast guard, restore,
concurrency, menu and home-section rules (T009, T029, T042, T051, T060).
"""

import asyncio
from collections.abc import Iterator
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from fixtures.appearance import add_standard_pages, recording_audit
from fixtures.booking_api import booking_api, migrated_url, student
from fixtures.planning import teacher_headers
from sqlalchemy import select

from studio.domain.palette import IRIS_TOKENS, ROLE_NAMES, preset_tokens
from studio.models import MediaAsset, MediaReference, StudioAppearance

SECTIONS = ["next_class", "upcoming_classes", "teachers", "news", "practical_info", "pricing"]
DRAFT = "/api/v1/admin/appearance/draft"
PUBLISH = "/api/v1/admin/appearance/publish"
EDITOR = "/api/v1/admin/appearance"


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


def route(name: str, visible: bool = True) -> dict:
    return {"kind": "route", "id": name, "visible": visible}


def page_entry(page_id, visible: bool = True) -> dict:
    return {"kind": "page", "id": str(page_id), "visible": visible}


def body(
    palette: dict | None = None, menu: list | None = None, sections: list | None = None
) -> dict:
    return {
        "palette": palette or {"kind": "preset", "presetId": "iris"},
        "menu": menu if menu is not None else [route("home"), route("schedule")],
        "homeSections": sections or [{"key": key, "visible": True} for key in SECTIONS],
    }


def match(version: int | str) -> dict[str, str]:
    return {"If-Match": f'"{version}"' if isinstance(version, int) else version}


async def states(sessions) -> dict[str, StudioAppearance]:
    async with sessions() as session:
        return {row.state: row for row in await session.scalars(select(StudioAppearance))}


# --- Foundation (T009) ------------------------------------------------------------------------


def test_save_and_publish_share_one_draft_version(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            owner_id = uuid4()
            owner = teacher_headers(owner_id, owner=True)
            editor = await client.get(EDITOR, headers=owner)
            assert editor.status_code == 200
            assert editor.headers["etag"] == '"1"'
            data = editor.json()
            assert data["draft"]["version"] == 1
            assert data["published"] is None
            assert data["hasPrevious"] is False
            # A studio's first draft is "balanced"; the published default is "subtle" (FR-098).
            assert data["hasUnpublishedChanges"] is True
            assert {preset["id"] for preset in data["presets"]} >= {"iris", "ocean"}
            assert _base(data["draft"]["tokens"]) == _base(IRIS_TOKENS)

            saved = await client.put(DRAFT, json=body(), headers=owner | match(1))
            assert saved.status_code == 200, saved.text
            assert saved.json()["draft"]["version"] == 2
            stale = await client.put(DRAFT, json=body(), headers=owner | match(1))
            assert stale.status_code == 412
            assert stale.json()["code"] == "appearance.version_conflict"
            missing = await client.put(DRAFT, json=body(), headers=owner)
            assert missing.status_code == 422

            with recording_audit() as audit:
                published = await client.post(PUBLISH, headers=owner | match(2))
                assert published.status_code == 200, published.text
                assert published.json()["published"]["version"] == 1
                assert published.json()["draft"]["version"] == 3
                again = await client.post(PUBLISH, headers=owner | match(2))
                assert again.status_code == 412
                second = await client.post(PUBLISH, headers=owner | match(3))
                assert second.status_code == 200
            assert [call["metadata"] for call in audit.calls] == [
                {"published_version": 1, "previous_version": 0},
                {"published_version": 2, "previous_version": 1},
            ]
            assert {call["eventType"] for call in audit.calls} == {"appearance.published"}
            assert all(call["actorId"] == owner_id for call in audit.calls)

            rows = await states(sessions)
            assert set(rows) == {"draft", "published", "previous"}
            assert (rows["published"].version, rows["previous"].version) == (2, 1)
            assert rows["published"].published_by_user_id == owner_id

    run(scenario())


def test_publish_is_refused_and_changes_nothing_when_the_log_is_down(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            owner = teacher_headers(uuid4(), owner=True)
            with recording_audit(fail=True):
                refused = await client.post(PUBLISH, headers=owner | match(1))
            assert refused.status_code == 503
            assert refused.json()["code"] == "appearance.audit_unavailable"
            rows = await states(sessions)
            assert set(rows) == {"draft"}
            assert rows["draft"].version == 1

    run(scenario())


# --- US1: palettes and the contrast guard (T029) -----------------------------------------------


def test_palette_preview_derives_without_saving(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            owner = teacher_headers(uuid4(), owner=True)
            preview = "/api/v1/admin/appearance/palette-preview"
            ok = await client.post(
                preview,
                json={"kind": "custom", "main": "#1F5F7A", "accent": "#b4532a"},
                headers=owner,
            )
            assert ok.status_code == 200, ok.text
            result = ok.json()
            assert result["main"] == "#1f5f7a"
            assert result["palette"] == {"kind": "custom", "main": "#1f5f7a", "accent": "#b4532a"}
            assert len(result["checks"]) == 42
            assert result["passes"] is True
            assert result["suggestions"] == {}
            assert (await states(sessions))["draft"].version == 1

            pale = await client.post(
                preview,
                json={"kind": "custom", "main": "#f4f4f4", "accent": "#b4532a"},
                headers=owner,
            )
            assert pale.json()["passes"] is False
            assert "light.primary.on_surface" in {
                check["id"] for check in pale.json()["checks"] if not check["passes"]
            }
            assert pale.json()["suggestions"]["main"].startswith("#")

            invalid = await client.post(
                preview, json={"kind": "custom", "main": "red", "accent": "#b4532a"}, headers=owner
            )
            assert invalid.status_code == 422
            assert (invalid.json()["code"], invalid.json()["field"]) == (
                "appearance.color_invalid",
                "main",
            )
            unknown = await client.post(
                preview, json={"kind": "preset", "presetId": "neon"}, headers=owner
            )
            assert unknown.json()["code"] == "appearance.preset_unknown"

    run(scenario())


def test_a_failing_palette_can_be_saved_but_not_published(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            owner = teacher_headers(uuid4(), owner=True)
            failing = {"kind": "custom", "main": "#f4f4f4", "accent": "#b4532a"}
            saved = await client.put(DRAFT, json=body(failing), headers=owner | match(1))
            assert saved.status_code == 200
            assert saved.json()["draft"]["contrastPasses"] is False
            with recording_audit() as audit:
                refused = await client.post(PUBLISH, headers=owner | match(2))
            assert refused.status_code == 422
            assert refused.json()["code"] == "appearance.contrast_failed"
            failing_ids = {item["id"] for item in refused.json()["items"]}
            assert "light.primary.on_surface" in failing_ids
            assert all(item["passes"] is False for item in refused.json()["items"])
            assert audit.calls == []

            ocean = await client.put(
                DRAFT, json=body({"kind": "preset", "presetId": "ocean"}), headers=owner | match(2)
            )
            assert _base(ocean.json()["draft"]["tokens"]) == _base(preset_tokens("ocean"))
            row = (await states(sessions))["draft"]
            assert (row.palette_kind, row.preset_id) == ("preset", "ocean")

    run(scenario())


# --- US14: colour roles and the contrast guard (T134) ------------------------------------------

ROUTES = [{"kind": "route", "id": key, "visible": True} for key in ("home", "schedule")]


def colour_body(palette: dict | None = None) -> dict:
    """A draft body with the 007 menu shape, which the colour tests do not vary."""
    return body(palette, menu=ROUTES)


PALE = {"kind": "custom", "main": "#f4f4f4", "accent": "#b4532a"}
TEAL = {"kind": "custom", "main": "#1f5f7a", "accent": "#b4532a"}


def test_publish_blocks_a_failing_colour_combination_and_names_the_pair(
    database_url: str,
) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            owner = teacher_headers(uuid4(), owner=True)
            saved = await client.put(
                DRAFT,
                json=colour_body(PALE) | {"colorIntensity": "vivid", "headerColor": "main"},
                headers=owner | match(1),
            )
            assert saved.status_code == 200, saved.text
            assert saved.json()["draft"]["contrastPasses"] is False
            with recording_audit() as audit:
                refused = await client.post(PUBLISH, headers=owner | match(2))
            problem = refused.json()
            assert refused.status_code == 422, refused.text
            assert problem["code"] == "appearance.contrast_failed"
            first = problem["items"][0]
            assert {"id", "foreground", "background", "ratio", "required"} <= set(first)
            assert "light.primary.on_surface" in {item["id"] for item in problem["items"]}
            assert problem["suggestions"]["main"].startswith("#")
            assert audit.calls == []
            assert "published" not in await states(sessions)

            fixed = await client.put(
                DRAFT,
                json=colour_body(TEAL) | {"colorIntensity": "vivid", "headerColor": "main"},
                headers=owner | match(2),
            )
            assert fixed.json()["draft"]["contrastPasses"] is True
            with recording_audit():
                published = await client.post(PUBLISH, headers=owner | match(3))
            assert published.status_code in (200, 204), published.text
            assert (await states(sessions))["published"].color_intensity == "vivid"

    run(scenario())


def test_only_the_chosen_intensity_header_and_footer_are_checked(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, _sessions):
            owner = teacher_headers(uuid4(), owner=True)

            async def failing_ids(version: int, **choices: str) -> tuple[set[str], int]:
                saved = await client.put(
                    DRAFT, json=colour_body(PALE) | choices, headers=owner | match(version)
                )
                assert saved.status_code == 200, saved.text
                checks = saved.json()["draft"]["checks"]
                return {c["id"] for c in checks if not c["passes"]}, len(checks)

            subtle, subtle_count = await failing_ids(1, colorIntensity="subtle")
            vivid, vivid_count = await failing_ids(2, colorIntensity="vivid")
            assert not any("menu_icon" in check for check in subtle)
            assert any("menu_icon" in check for check in vivid)
            assert vivid_count > subtle_count

            _, neutral_count = await failing_ids(3, colorIntensity="subtle", headerColor="neutral")
            _, main_count = await failing_ids(4, colorIntensity="subtle", headerColor="main")
            assert main_count >= neutral_count

    run(scenario())


def test_a_combination_that_passes_publishes_with_every_header_and_footer_choice(
    database_url: str,
) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            owner = teacher_headers(uuid4(), owner=True)
            version = 1
            for choice in ("neutral", "main", "accent", "secondary"):
                saved = await client.put(
                    DRAFT,
                    json=colour_body(TEAL)
                    | {
                        "secondaryColor": "#ffd400",
                        "colorIntensity": "balanced",
                        "headerColor": choice,
                        "footerColor": choice,
                    },
                    headers=owner | match(version),
                )
                assert saved.status_code == 200, saved.text
                with recording_audit():
                    published = await client.post(PUBLISH, headers=owner | match(version + 1))
                assert published.status_code in (200, 204), (choice, published.text)
                version += 2
            row = (await states(sessions))["published"]
            assert (row.header_color, row.footer_color) == ("secondary", "secondary")

    run(scenario())


def test_published_tokens_include_the_role_tokens(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, _sessions):
            owner = teacher_headers(uuid4(), owner=True)
            saved = await client.put(
                DRAFT,
                json=colour_body(TEAL)
                | {"secondaryColor": "#E0A000", "colorIntensity": "vivid", "headerColor": "main"},
                headers=owner | match(1),
            )
            assert saved.status_code == 200, saved.text
            with recording_audit():
                assert (await client.post(PUBLISH, headers=owner | match(2))).status_code in (
                    200,
                    204,
                )
            public = (await client.get("/api/v1/appearance")).json()
            assert public["secondaryColor"] == "#e0a000"
            assert (public["colorIntensity"], public["headerColor"]) == ("vivid", "main")
            for theme in ("light", "dark"):
                assert set(ROLE_NAMES) <= set(public["tokens"][theme])
            sheet = (await client.get("/api/v1/appearance.css")).text
            assert all(f"--color-{name}" in sheet for name in ROLE_NAMES)

    run(scenario())


def test_invalid_colour_fields_are_refused(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, _sessions):
            owner = teacher_headers(uuid4(), owner=True)
            for field, value in (
                ("secondaryColor", "gold"),
                ("colorIntensity", "loud"),
                ("headerColor", "pink"),
                ("footerColor", "pink"),
            ):
                refused = await client.put(
                    DRAFT, json=colour_body() | {field: value}, headers=owner | match(1)
                )
                assert refused.status_code == 422, (field, refused.text)
                assert refused.json()["field"] == field

    run(scenario())


# --- US2: menu rules (T042) ------------------------------------------------------------------


def test_menu_is_saved_with_every_resolved_entry(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            pages = await add_standard_pages(sessions)
            owner = teacher_headers(uuid4(), owner=True)
            menu = [
                route("home"),
                route("schedule"),
                page_entry(pages["tarifs"]),
                route("teachers"),
                route("news", False),
            ]
            saved = await client.put(DRAFT, json=body(menu=menu), headers=owner | match(1))
            assert saved.status_code == 200, saved.text
            entries = saved.json()["draft"]["menu"]
            assert [(e["kind"], e["id"], e["visible"], e["locked"]) for e in entries] == [
                ("route", "home", True, True),
                ("route", "schedule", True, True),
                ("page", str(pages["tarifs"]), True, False),
                ("route", "teachers", True, False),
                ("route", "news", False, False),
                ("route", "pricing", True, False),
                ("page", str(pages["studio"]), True, False),
            ]
            assert entries[2]["page"]["slug"] == "tarifs"

            hidden_schedule = [route("schedule", False)]
            refused = await client.put(
                DRAFT, json=body(menu=hidden_schedule), headers=owner | match(2)
            )
            assert refused.status_code == 422
            assert (refused.json()["code"], refused.json()["field"]) == (
                "locked_entry",
                "menu[0].visible",
            )
            for invalid in (
                [route("blog")],
                [route("news"), route("news", False)],
                [{"kind": "route", "id": "news"}],
                [{"key": "news", "visible": True}],
            ):
                response = await client.put(
                    DRAFT, json=body(menu=invalid), headers=owner | match(2)
                )
                assert response.status_code == 422, invalid
                assert response.json()["code"] == "appearance.menu_invalid", invalid
                assert response.json()["field"].startswith("menu["), invalid
            # Archived pages in a stale editor are dropped, not refused.
            stale = await client.put(
                DRAFT,
                json=body(menu=[*body()["menu"], page_entry(pages["archived"])]),
                headers=owner | match(2),
            )
            assert stale.status_code == 200
            assert str(pages["archived"]) not in {e["id"] for e in stale.json()["draft"]["menu"]}

    run(scenario())


# --- US3: discard, restore, concurrency (T051) -----------------------------------------------


def test_discard_and_restores(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            owner = teacher_headers(uuid4(), owner=True)
            ocean = body({"kind": "preset", "presetId": "ocean"})
            slate = body({"kind": "preset", "presetId": "slate"})
            with recording_audit():
                # Nothing published yet: discard returns to the Iris default.
                await client.put(DRAFT, json=ocean, headers=owner | match(1))
                editor = (await client.get(EDITOR, headers=owner)).json()
                assert editor["hasUnpublishedChanges"] is True
                discarded = await client.post(f"{DRAFT}/discard", headers=owner | match(2))
                assert _base(discarded.json()["draft"]["tokens"]) == _base(IRIS_TOKENS)
                assert discarded.json()["hasUnpublishedChanges"] is False

                none = await client.post(f"{DRAFT}/restore-previous", headers=owner | match(3))
                assert none.status_code == 409
                assert none.json()["code"] == "appearance.no_previous"

                await client.put(DRAFT, json=ocean, headers=owner | match(3))
                first = await client.post(PUBLISH, headers=owner | match(4))
                assert first.json()["hasUnpublishedChanges"] is False
                await client.put(DRAFT, json=slate, headers=owner | match(5))
                second = await client.post(PUBLISH, headers=owner | match(6))
                assert second.json()["hasPrevious"] is True

                await client.put(DRAFT, json=body(), headers=owner | match(7))
                discarded = await client.post(f"{DRAFT}/discard", headers=owner | match(8))
                assert _base(discarded.json()["draft"]["tokens"]) == _base(preset_tokens("slate"))

                previous = await client.post(f"{DRAFT}/restore-previous", headers=owner | match(9))
                assert previous.status_code == 200
                assert _base(previous.json()["draft"]["tokens"]) == _base(preset_tokens("ocean"))
                assert previous.json()["draft"]["version"] == 10

                default = await client.post(f"{DRAFT}/restore-default", headers=owner | match(10))
                draft = default.json()["draft"]
                assert _base(draft["tokens"]) == _base(IRIS_TOKENS)
                assert [e["id"] for e in draft["menu"]] == [
                    "home",
                    "schedule",
                    "teachers",
                    "news",
                    "pricing",
                ]
                assert draft["logo"] is None and draft["icon"] is None

                for action in ("discard", "restore-default", "restore-previous"):
                    stale = await client.post(f"{DRAFT}/{action}", headers=owner | match(1))
                    assert stale.status_code == 412, action

    run(scenario())


def test_two_owners_never_overwrite_each_other(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            first = teacher_headers(uuid4(), owner=True)
            second = teacher_headers(uuid4(), owner=True)
            opened = (await client.get(EDITOR, headers=second)).json()["draft"]["version"]
            saved = await client.put(DRAFT, json=body(), headers=first | match(opened))
            assert saved.status_code == 200
            late = await client.put(DRAFT, json=body(), headers=second | match(opened))
            assert late.status_code == 412

            reopened = saved.json()["draft"]["version"]
            with recording_audit():
                done = await client.post(PUBLISH, headers=first | match(reopened))
                assert done.status_code == 200
                late_publish = await client.post(PUBLISH, headers=second | match(reopened))
            assert late_publish.status_code == 412
            assert late_publish.json()["code"] == "appearance.version_conflict"

    run(scenario())


def test_visitors_see_only_the_published_appearance_while_a_draft_differs(
    database_url: str,
) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            owner = teacher_headers(uuid4(), owner=True)
            with recording_audit():
                await client.put(
                    DRAFT,
                    json=body({"kind": "preset", "presetId": "ocean"}),
                    headers=owner | match(1),
                )
                await client.post(PUBLISH, headers=owner | match(2))
            await client.put(
                DRAFT, json=body({"kind": "preset", "presetId": "slate"}), headers=owner | match(3)
            )
            for headers in ({}, student(uuid4())):
                seen = (await client.get("/api/v1/appearance", headers=headers)).json()
                assert _base(seen["tokens"]) == _base(preset_tokens("ocean"))

    run(scenario())


# --- US4: home sections (T060) ---------------------------------------------------------------


def test_home_sections_order_visibility_and_independence(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            owner = teacher_headers(uuid4(), owner=True)
            order = [
                {"key": "teachers", "visible": True},
                {"key": "upcoming_classes", "visible": True},
                {"key": "practical_info", "visible": True},
                {"key": "news", "visible": False},
            ]
            menu = [route("home"), route("schedule"), route("teachers", False)]
            saved = await client.put(
                DRAFT, json=body(menu=menu, sections=order), headers=owner | match(1)
            )
            assert saved.status_code == 200, saved.text
            with recording_audit():
                await client.post(PUBLISH, headers=owner | match(2))
            public = (await client.get("/api/v1/appearance")).json()
            # The four pre-010 keys are accepted; pricing is inserted after teachers and
            # next_class first (both visible).
            assert public["homeSections"] == [
                {"key": "next_class", "visible": True},
                {"key": "teachers", "visible": True},
                {"key": "pricing", "visible": True},
                {"key": "upcoming_classes", "visible": True},
                {"key": "practical_info", "visible": True},
            ]
            # Hiding Teachers in the menu leaves its home section visible (FR-025).
            assert "teachers" not in [entry["id"] for entry in public["menu"]]

            for invalid in (
                order[:3],
                [*order[:3], {"key": "teachers", "visible": True}],
                [*order[:3], {"key": "introduction", "visible": True}],
                [*order, {"key": "news", "visible": True}],
                [*order, {"key": "pricing", "visible": True}, {"key": "news", "visible": True}],
            ):
                response = await client.put(
                    DRAFT, json=body(sections=invalid), headers=owner | match(3)
                )
                assert response.status_code == 422
                assert response.json()["code"] == "appearance.home_sections_invalid"

    run(scenario())


def test_next_class_section_round_trips_hidden_and_reordered(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            owner = teacher_headers(uuid4(), owner=True)
            order = [
                {"key": "teachers", "visible": True},
                {"key": "next_class", "visible": False},
                {"key": "upcoming_classes", "visible": True},
                {"key": "news", "visible": True},
                {"key": "practical_info", "visible": True},
                {"key": "pricing", "visible": True},
            ]
            saved = await client.put(DRAFT, json=body(sections=order), headers=owner | match(1))
            assert saved.status_code == 200, saved.text
            with recording_audit():
                await client.post(PUBLISH, headers=owner | match(2))
            public = (await client.get("/api/v1/appearance")).json()
            # The public read lists visible sections only.
            assert public["homeSections"] == [e for e in order if e["visible"]]
            draft = (await client.get("/api/v1/admin/appearance", headers=owner)).json()
            assert draft["draft"]["homeSections"] == order
            with_count = [dict(e) for e in order]
            with_count[1]["count"] = 3
            rejected = await client.put(
                DRAFT, json=body(sections=with_count), headers=owner | match(3)
            )
            assert rejected.status_code == 422
            assert rejected.json()["code"] == "appearance.home_sections_invalid"

    run(scenario())


def _counted(count) -> list[dict]:
    return [
        {"key": key, "visible": True} | ({"count": count} if key == "upcoming_classes" else {})
        for key in SECTIONS
    ]


def test_upcoming_classes_count_round_trips_through_publish_and_the_public_read(
    database_url: str,
) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            owner = teacher_headers(uuid4(), owner=True)
            saved = await client.put(
                DRAFT, json=body(sections=_counted(8)), headers=owner | match(1)
            )
            assert saved.status_code == 200, saved.text
            draft = (await client.get("/api/v1/admin/appearance", headers=owner)).json()
            assert draft["draft"]["homeSections"][1] == {
                "key": "upcoming_classes",
                "visible": True,
                "count": 8,
            }
            with recording_audit():
                published = await client.post(PUBLISH, headers=owner | match(2))
            assert published.status_code == 200, published.text
            public = (await client.get("/api/v1/appearance")).json()
            by_key = {entry["key"]: entry for entry in public["homeSections"]}
            assert by_key["upcoming_classes"]["count"] == 8
            assert all("count" not in e for k, e in by_key.items() if k != "upcoming_classes")

    run(scenario())


def test_an_absent_count_is_not_stored_and_the_pre_010_four_keys_still_work(
    database_url: str,
) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            owner = teacher_headers(uuid4(), owner=True)
            saved = await client.put(DRAFT, json=body(), headers=owner | match(1))
            assert saved.status_code == 200, saved.text
            draft = (await client.get("/api/v1/admin/appearance", headers=owner)).json()
            assert all("count" not in entry for entry in draft["draft"]["homeSections"])
            counted = await client.put(
                DRAFT, json=body(sections=_counted(12)), headers=owner | match(2)
            )
            assert counted.status_code == 200, counted.text
            low = await client.put(DRAFT, json=body(sections=_counted(1)), headers=owner | match(3))
            assert low.status_code == 200, low.text

    run(scenario())


def test_an_invalid_count_is_refused(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            owner = teacher_headers(uuid4(), owner=True)
            on_news = [
                {"key": k, "visible": True} | ({"count": 3} if k == "news" else {})
                for k in SECTIONS
            ]
            attempts = [_counted(value) for value in (0, 13, -1, True, 2.5, "5", None)]
            attempts.append(on_news)
            for sections in attempts:
                response = await client.put(
                    DRAFT, json=body(sections=sections), headers=owner | match(1)
                )
                assert response.status_code == 422, sections
                assert response.json()["code"] == "appearance.home_sections_invalid"
                assert response.json()["field"] == "homeSections"

    run(scenario())


# --- US12: header, announcement, and footer (T125, T125a) --------------------------------------

EXTERNAL_ID = "6f1f1c9e-5b0e-4a5e-9f55-0a1b2c3d4e5f"
ANNOUNCEMENT = {
    "text": {"fr": "Fermé le 1er mai", "en": "Closed on May 1st"},
    "url": "/news",
    "startsOn": "2026-04-28",
    "endsOn": "2026-05-02",
}


def header_footer(pages: dict) -> dict:
    """A menu with a renamed route and an external link, an announcement, and a footer."""
    return {
        "menu": [
            route("home"),
            route("schedule"),
            {**route("teachers"), "label": {"fr": "Profs", "en": "Coaches"}},
            {
                "kind": "external",
                "id": EXTERNAL_ID,
                "url": "https://example.org/blog",
                "visible": True,
                "label": {"fr": "Blog", "en": None},
            },
        ],
        "announcement": ANNOUNCEMENT,
        "footer": {
            "text": {"fr": "<p>Bienvenue</p>", "en": None},
            "columns": [
                {
                    "title": {"fr": "Le studio", "en": "The studio"},
                    "links": [
                        {"kind": "page", "pageId": str(pages["tarifs"])},
                        {"kind": "route", "route": "news"},
                        {"kind": "page", "pageId": str(pages["studio"])},
                    ],
                }
            ],
            "social": [{"network": "instagram", "url": "https://instagram.com/iris"}],
            "showAddress": True,
            "showContact": False,
            "showHours": True,
        },
    }


def test_header_and_footer_fields_save_and_left_out_fields_keep_the_draft(
    database_url: str,
) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            pages = await add_standard_pages(sessions)
            owner = teacher_headers(uuid4(), owner=True)
            extra = header_footer(pages)
            saved = await client.put(DRAFT, json=body() | extra, headers=owner | match(1))
            assert saved.status_code == 200, saved.text
            draft = saved.json()["draft"]
            assert draft["announcement"] == ANNOUNCEMENT
            assert draft["footer"]["columns"][0]["title"]["fr"] == "Le studio"
            assert draft["footer"]["showHours"] is True
            by_id = {entry["id"]: entry for entry in draft["menu"]}
            assert by_id["teachers"]["label"] == {"fr": "Profs", "en": "Coaches"}
            assert by_id[EXTERNAL_ID]["url"] == "https://example.org/blog"
            assert (
                by_id[EXTERNAL_ID]["kind"] == "external" and by_id[EXTERNAL_ID]["locked"] is False
            )

            # Leaving announcement and footer out keeps the draft's values.
            again = await client.put(DRAFT, json=body(menu=extra["menu"]), headers=owner | match(2))
            assert again.status_code == 200, again.text
            assert again.json()["draft"]["announcement"] == ANNOUNCEMENT
            assert again.json()["draft"]["footer"] == draft["footer"]

            # An explicit null clears them.
            cleared = await client.put(
                DRAFT,
                json=body(menu=extra["menu"]) | {"announcement": None, "footer": None},
                headers=owner | match(3),
            )
            assert cleared.json()["draft"]["announcement"] is None
            assert cleared.json()["draft"]["footer"] is None

    run(scenario())


def test_the_draft_menu_takes_only_the_007_shape_with_a_field_path(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, _sessions):
            owner = teacher_headers(uuid4(), owner=True)
            menu = [route("home"), {"key": "news", "visible": True}]
            refused = await client.put(DRAFT, json=body(menu=menu), headers=owner | match(1))
            assert refused.status_code == 422
            assert (refused.json()["code"], refused.json()["field"]) == (
                "appearance.menu_invalid",
                "menu[1]",
            )
            external = {
                "kind": "external",
                "id": EXTERNAL_ID,
                "url": "http://example.org",
                "visible": True,
                "label": {"fr": "Blog", "en": None},
            }
            insecure = await client.put(
                DRAFT, json=body(menu=[*body()["menu"], external]), headers=owner | match(1)
            )
            assert (insecure.json()["code"], insecure.json()["field"]) == (
                "link_scheme_not_allowed",
                "menu[2].url",
            )
            # Nothing was saved.
            assert (await client.get(EDITOR, headers=owner)).json()["draft"]["version"] == 1

    run(scenario())


def test_header_and_footer_validation_errors_carry_codes_and_paths(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, _sessions):
            owner = teacher_headers(uuid4(), owner=True)
            cases = [
                (
                    {"announcement": ANNOUNCEMENT | {"endsOn": "2026-04-01"}},
                    "announcement_dates_invalid",
                    "announcement.endsOn",
                ),
                (
                    {"footer": {"columns": [{"title": {"fr": "x"}, "links": []}] * 4}},
                    "too_many_items",
                    "footer.columns",
                ),
                (
                    {
                        "footer": {
                            "columns": [
                                {
                                    "title": {"fr": "x"},
                                    "links": [
                                        {
                                            "kind": "external",
                                            "url": "http://a.b",
                                            "label": {"fr": "a"},
                                        }
                                    ],
                                }
                            ]
                        }
                    },
                    "link_scheme_not_allowed",
                    "footer.columns[0].links[0].url",
                ),
            ]
            for extra, code, field in cases:
                refused = await client.put(DRAFT, json=body() | extra, headers=owner | match(1))
                assert refused.status_code == 422, refused.text
                assert (refused.json()["code"], refused.json()["field"]) == (code, field)

    run(scenario())


def test_a_stale_save_gives_412_with_who_and_when_and_changes_nothing(
    database_url: str,
) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            pages = await add_standard_pages(sessions)
            first_id = uuid4()
            first = teacher_headers(first_id, owner=True)
            second = teacher_headers(uuid4(), owner=True)
            saved = await client.put(
                DRAFT, json=body() | header_footer(pages), headers=first | match(1)
            )
            assert saved.status_code == 200
            stale = await client.put(
                DRAFT,
                json=body() | {"announcement": None, "footer": None},
                headers=second | match(1),
            )
            assert stale.status_code == 412
            problem = stale.json()
            assert problem["code"] == "appearance.version_conflict"
            assert problem["changedAt"]
            assert problem["changedBy"]["userId"] == str(first_id)
            assert "displayName" in problem["changedBy"]
            draft = (await client.get(EDITOR, headers=second)).json()["draft"]
            assert draft["version"] == 2 and draft["announcement"] == ANNOUNCEMENT

            # A stale publish says so without who and when, and publishes nothing.
            with recording_audit() as audit:
                stale_publish = await client.post(PUBLISH, headers=second | match(1))
            assert stale_publish.status_code == 412
            assert stale_publish.json()["code"] == "appearance.version_conflict"
            assert "changedAt" not in stale_publish.json()
            assert audit.calls == []
            assert "published" not in await states(sessions)

    run(scenario())


def test_publish_carries_the_header_and_footer_fields_and_preview_shows_the_draft(
    database_url: str,
) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            pages = await add_standard_pages(sessions)
            owner = teacher_headers(uuid4(), owner=True)
            extra = header_footer(pages)
            await client.put(DRAFT, json=body() | extra, headers=owner | match(1))
            with recording_audit() as audit:
                published = await client.post(PUBLISH, headers=owner | match(2))
            assert published.status_code == 200, published.text
            assert [call["eventType"] for call in audit.calls] == ["appearance.published"]

            public = (await client.get("/api/v1/appearance")).json()
            by_id = {entry["id"]: entry for entry in public["menu"]}
            assert by_id["teachers"]["label"] == {"fr": "Profs", "en": "Coaches"}
            assert by_id[EXTERNAL_ID]["url"] == "https://example.org/blog"
            assert public["announcement"] == ANNOUNCEMENT
            assert public["footer"]["social"] == extra["footer"]["social"]

            # The next draft differs from what visitors see: preview serves it, public does not.
            changed = {"announcement": ANNOUNCEMENT | {"text": {"fr": "Autre", "en": None}}}
            await client.put(
                DRAFT, json=body(menu=extra["menu"]) | changed, headers=owner | match(3)
            )
            preview = (await client.get(EDITOR, headers=owner)).json()
            assert preview["draft"]["announcement"]["text"]["fr"] == "Autre"
            assert preview["hasUnpublishedChanges"] is True
            public = (await client.get("/api/v1/appearance")).json()
            assert public["announcement"]["text"]["fr"] == "Fermé le 1er mai"

    run(scenario())


def test_footer_page_links_to_pages_that_are_no_longer_published_are_dropped_on_read(
    database_url: str,
) -> None:
    from sqlalchemy import update

    from studio.models import ContentPage

    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            pages = await add_standard_pages(sessions)
            owner = teacher_headers(uuid4(), owner=True)
            await client.put(DRAFT, json=body() | header_footer(pages), headers=owner | match(1))
            with recording_audit():
                await client.post(PUBLISH, headers=owner | match(2))
            async with sessions() as session, session.begin():
                await session.execute(
                    update(ContentPage)
                    .where(ContentPage.id == pages["tarifs"])
                    .values(status="archived")
                )
            expected = [
                {"kind": "route", "route": "news"},
                {"kind": "page", "pageId": str(pages["studio"])},
            ]
            public = (await client.get("/api/v1/appearance")).json()
            assert public["footer"]["columns"][0]["links"] == expected
            draft = (await client.get(EDITOR, headers=owner)).json()["draft"]
            assert draft["footer"]["columns"][0]["links"] == expected

    run(scenario())


def test_publish_checks_the_header_and_footer_fields_again(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            pages = await add_standard_pages(sessions)
            owner = teacher_headers(uuid4(), owner=True)
            await client.put(DRAFT, json=body() | header_footer(pages), headers=owner | match(1))
            # A stored announcement that no longer passes (dates reversed) blocks publishing.
            async with sessions() as session, session.begin():
                row = (await session.scalars(select(StudioAppearance))).one()
                row.announcement = ANNOUNCEMENT | {"endsOn": "2026-04-01"}
            with recording_audit() as audit:
                refused = await client.post(PUBLISH, headers=owner | match(2))
            assert refused.status_code == 422
            assert refused.json()["code"] == "announcement_dates_invalid"
            assert audit.calls == []
            assert "published" not in await states(sessions)

    run(scenario())


def test_a_draft_without_schedule_is_refused_and_changes_nothing(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, _sessions):
            owner = teacher_headers(uuid4(), owner=True)
            refused = await client.put(
                DRAFT, json=body(menu=[route("home"), route("news")]), headers=owner | match(1)
            )
            assert refused.status_code == 422
            assert (refused.json()["code"], refused.json()["field"]) == ("locked_entry", "menu")
            assert (await client.get(EDITOR, headers=owner)).json()["draft"]["version"] == 1

    run(scenario())


# --- Footer images (T129): appearance_footer media references ---------------------------------


async def add_image(sessions) -> UUID:
    async with sessions() as session, session.begin():
        asset = MediaAsset(
            alt_text="Alt",
            variant_480=b"x",
            variant_960=b"x",
            variant_1600=b"x",
            width=1600,
            height=900,
            uploaded_by_user_id=uuid4(),
        )
        session.add(asset)
    return asset.id


def footer_with(*media_ids: UUID | str) -> dict:
    images = "".join(f'<img data-media-id="{m}" alt="x">' for m in media_ids)
    return {"footer": {"text": {"fr": f"<p>Bonjour</p>{images}", "en": None}}}


async def footer_refs(sessions) -> dict[str, set[UUID]]:
    """Referenced image ids per appearance state, for the ``appearance_footer`` kind."""
    async with sessions() as session:
        ids = {row.id: row.state for row in await session.scalars(select(StudioAppearance))}
        found: dict[str, set[UUID]] = {}
        for ref in await session.scalars(select(MediaReference)):
            assert ref.item_kind == "appearance_footer"
            assert ids[ref.item_id] == ref.item_state
            found.setdefault(ref.item_state, set()).add(ref.media_id)
        return found


def test_footer_images_keep_per_state_references_through_every_operation(
    database_url: str,
) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            owner = teacher_headers(uuid4(), owner=True)
            first, second = await add_image(sessions), await add_image(sessions)
            with recording_audit():
                saved = await client.put(
                    DRAFT, json=body() | footer_with(first), headers=owner | match(1)
                )
                assert saved.status_code == 200
                assert await footer_refs(sessions) == {"draft": {first}}

                await client.post(PUBLISH, headers=owner | match(2))
                assert await footer_refs(sessions) == {"draft": {first}, "published": {first}}

                await client.put(
                    DRAFT, json=body() | footer_with(second, second), headers=owner | match(3)
                )
                assert await footer_refs(sessions) == {"draft": {second}, "published": {first}}

                discarded = await client.post(f"{DRAFT}/discard", headers=owner | match(4))
                assert discarded.status_code == 200
                assert await footer_refs(sessions) == {"draft": {first}, "published": {first}}

                await client.put(DRAFT, json=body() | footer_with(second), headers=owner | match(5))
                await client.post(PUBLISH, headers=owner | match(6))
                assert await footer_refs(sessions) == {
                    "draft": {second},
                    "published": {second},
                    "previous": {first},
                }

                await client.put(DRAFT, json=body() | {"footer": None}, headers=owner | match(7))
                assert await footer_refs(sessions) == {"published": {second}, "previous": {first}}
                restored = await client.post(f"{DRAFT}/restore-previous", headers=owner | match(8))
                assert restored.status_code == 200
                assert await footer_refs(sessions) == {
                    "draft": {first},
                    "published": {second},
                    "previous": {first},
                }

                await client.post(f"{DRAFT}/restore-default", headers=owner | match(9))
                assert await footer_refs(sessions) == {
                    "published": {second},
                    "previous": {first},
                }
                # Publishing again drops the oldest state's references with its row.
                await client.put(DRAFT, json=body(), headers=owner | match(10))
                await client.post(PUBLISH, headers=owner | match(11))
                assert await footer_refs(sessions) == {"previous": {second}}

    run(scenario())


def test_an_unknown_footer_image_is_refused_with_its_field_path(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            owner = teacher_headers(uuid4(), owner=True)
            for bad in (uuid4(), "not-a-uuid"):
                refused = await client.put(
                    DRAFT, json=body() | footer_with(bad), headers=owner | match(1)
                )
                assert refused.status_code == 422
                assert refused.json()["code"] == "media_not_allowed"
                assert refused.json()["field"] == "footer.text.fr"
            assert await footer_refs(sessions) == {}
            assert (await client.get(EDITOR, headers=owner)).json()["draft"]["footer"] is None

    run(scenario())


def test_a_footer_reference_blocks_deleting_the_image(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            owner = teacher_headers(uuid4(), owner=True)
            image = await add_image(sessions)
            await client.put(DRAFT, json=body() | footer_with(image), headers=owner | match(1))
            blocked = await client.delete(f"/api/v1/admin/media/{image}", headers=owner)
            assert blocked.status_code == 409
            assert blocked.json()["code"] == "media_in_use"
            await client.put(DRAFT, json=body() | {"footer": None}, headers=owner | match(2))
            with recording_audit():
                freed = await client.delete(f"/api/v1/admin/media/{image}", headers=owner)
            assert freed.status_code == 204

    run(scenario())
