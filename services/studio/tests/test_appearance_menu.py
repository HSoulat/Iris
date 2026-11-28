"""Menu reconciliation and validation (feature 005, research §6; T007, T041). No database."""

from uuid import uuid4

import pytest

from studio.api.errors import PlanningProblem
from studio.domain.appearance import (
    DEFAULT_HOME_SECTIONS,
    DEFAULT_MENU,
    normalise_home_sections,
    resolve_menu,
    validate_home_sections,
    validate_menu,
)
from studio.models import ContentPage


def page(slug: str, position: int, title: str, label: str | None = None) -> ContentPage:
    return ContentPage(
        id=uuid4(),
        slug=slug,
        title=title,
        navigation_label=label,
        navigation_position=position,
        status="published",
    )


TARIFS = page("tarifs", 1, "Tarifs")
STUDIO = page("le-studio", 2, "Le studio", label="Studio")


def keys(entries: list[dict]) -> list[str]:
    return [
        entry["id"] if entry["kind"] == "route" else f"{entry['kind']}:{entry['id']}"
        for entry in entries
    ]


def route(name: str, visible: bool = True) -> dict:
    return {"kind": "route", "id": name, "visible": visible}


def page_entry(item: ContentPage, visible: bool = True) -> dict:
    return {"kind": "page", "id": str(item.id), "visible": visible}


def test_default_menu_appends_pages_in_navigation_order() -> None:
    resolved = resolve_menu(DEFAULT_MENU, [TARIFS, STUDIO])
    assert keys(resolved) == [
        "home",
        "schedule",
        "teachers",
        "news",
        "pricing",
        f"page:{TARIFS.id}",
        f"page:{STUDIO.id}",
    ]
    assert all(entry["visible"] for entry in resolved)
    assert [entry["locked"] for entry in resolved[:3]] == [True, True, False]
    assert resolved[5]["page"] == {
        "id": str(TARIFS.id),
        "slug": "tarifs",
        "label": {"fr": "Tarifs", "en": None},
    }
    assert resolved[6]["page"]["label"] == {"fr": "Studio", "en": None}
    assert resolved[5]["kind"] == "page" and resolved[0]["kind"] == "route"


def test_unpublished_pages_are_dropped_and_order_is_kept() -> None:
    archived = uuid4()
    config = [
        page_entry(STUDIO),
        route("home"),
        {"kind": "page", "id": str(archived), "visible": True},
        route("schedule"),
        route("news", False),
        route("teachers"),
    ]
    resolved = resolve_menu(config, [STUDIO])
    assert keys(resolved) == [
        f"page:{STUDIO.id}",
        "home",
        "schedule",
        "news",
        "teachers",
        "pricing",
    ]
    assert resolved[3]["visible"] is False


def test_missing_entries_are_restored() -> None:
    config = [route("schedule"), route("home"), route("teachers", False)]
    resolved = resolve_menu(config, [TARIFS])
    # News and pricing are inserted after the fixed entries that precede them; Tarifs goes last.
    assert keys(resolved) == [
        "schedule",
        "home",
        "teachers",
        "news",
        "pricing",
        f"page:{TARIFS.id}",
    ]
    assert resolved[3]["visible"] is True
    assert resolved[4]["visible"] is True


def test_menu_without_pricing_gets_it_after_news() -> None:
    config = [route("home"), route("schedule"), route("teachers"), route("news")]
    resolved = resolve_menu(config, [])
    assert keys(resolved) == ["home", "schedule", "teachers", "news", "pricing"]
    assert resolved[4]["visible"] is True
    assert resolved[4].get("locked", False) is False


def test_pricing_can_be_hidden_and_is_not_locked() -> None:
    resolved = resolve_menu([route("pricing", False)], [])
    assert resolved[keys(resolved).index("pricing")]["visible"] is False


def test_locked_entries_always_resolve_visible() -> None:
    resolved = resolve_menu([route("home", False)], [])
    assert resolved[0] == {
        "kind": "route",
        "id": "home",
        "visible": True,
        "locked": True,
        "label": None,
    }


def test_external_entries_and_labels_are_kept() -> None:
    external = {
        "kind": "external",
        "id": str(uuid4()),
        "url": "https://example.org",
        "visible": True,
        "label": {"fr": "Blog", "en": None},
    }
    labelled = {**route("teachers"), "label": {"fr": "Profs", "en": "Coaches"}}
    resolved = resolve_menu([external, labelled], [])
    link = next(e for e in resolved if e["kind"] == "external")
    assert link["url"] == "https://example.org" and link["label"]["fr"] == "Blog"
    assert link["locked"] is False
    assert next(e for e in resolved if e["id"] == "teachers")["label"]["en"] == "Coaches"


def test_validate_menu_rules() -> None:
    published = {TARIFS.id}
    valid = [page_entry(TARIFS), route("home"), route("schedule"), route("news", False)]
    assert validate_menu(valid, published) == valid
    # A page that is no longer published is dropped, not refused.
    gone = {"kind": "page", "id": str(uuid4()), "visible": True}
    assert validate_menu([route("home"), route("schedule"), gone], published) == [
        route("home"),
        route("schedule"),
    ]

    cases = [
        ([route("news"), route("news")], "appearance.menu_invalid", "menu[1]"),
        ([route("blog")], "appearance.menu_invalid", "menu[0]"),
        (
            [{"kind": "page", "id": "not-a-uuid", "visible": True}],
            "appearance.menu_invalid",
            "menu[0]",
        ),
        ([{"kind": "route", "id": "news", "visible": "yes"}], "appearance.menu_invalid", "menu[0]"),
        ([{"key": "news", "visible": True}], "appearance.menu_invalid", "menu[0]"),
        (
            [{"kind": "page", "id": str(uuid4()), "visible": True} for _ in range(61)],
            "appearance.menu_invalid",
            "menu",
        ),
    ]
    for entries, code, field in cases:
        with pytest.raises(PlanningProblem) as problem:
            validate_menu(entries, published)
        assert (problem.value.code, problem.value.field, problem.value.status_code) == (
            code,
            field,
            422,
        )
    for name in ("home", "schedule"):
        with pytest.raises(PlanningProblem) as problem:
            validate_menu([route(name, False)], published)
        assert (problem.value.code, problem.value.field) == ("locked_entry", "menu[0].visible")


# --- 010 US8: home sections accept the pre-010 list and gain `pricing` ----------------------

OLD_SECTIONS = ["upcoming_classes", "teachers", "news", "practical_info"]


def sections(names: list[str]) -> list[dict]:
    return [{"key": name, "visible": True} for name in names]


def test_home_sections_accept_all_six_keys() -> None:
    entries = sections(["next_class", *OLD_SECTIONS, "pricing"])
    assert validate_home_sections(entries) == entries


def test_next_class_can_be_hidden_and_reordered() -> None:
    entries = sections(["teachers", "next_class", "upcoming_classes", "news", "practical_info"])
    entries.insert(1, {"key": "pricing", "visible": True})
    entries[2]["visible"] = False
    assert validate_home_sections(entries) == entries


def test_next_class_rejects_count() -> None:
    entries = sections(["next_class", *OLD_SECTIONS, "pricing"])
    entries[0]["count"] = 3
    with pytest.raises(PlanningProblem) as caught:
        validate_home_sections(entries)
    assert caught.value.code == "appearance.home_sections_invalid"


def test_five_key_home_sections_gain_next_class_first_and_visible() -> None:
    entries = sections([*OLD_SECTIONS, "pricing"])
    assert validate_home_sections(entries) == [{"key": "next_class", "visible": True}, *entries]
    assert normalise_home_sections(entries)[0] == {"key": "next_class", "visible": True}


def test_defaults_list_next_class_first() -> None:
    assert DEFAULT_HOME_SECTIONS[0] == {"key": "next_class", "visible": True}
    assert len(DEFAULT_HOME_SECTIONS) == 6


def test_four_key_home_sections_gain_pricing_after_teachers() -> None:
    result = validate_home_sections(sections(OLD_SECTIONS))
    assert [entry["key"] for entry in result] == [
        "next_class",
        "upcoming_classes",
        "teachers",
        "pricing",
        "news",
        "practical_info",
    ]
    assert result[3] == {"key": "pricing", "visible": True}


def test_home_sections_reject_other_lists() -> None:
    for invalid in (
        sections(OLD_SECTIONS[:3]),
        sections([*OLD_SECTIONS, "pricing", "news"]),
        sections(["next_class", *OLD_SECTIONS, "pricing", "news"]),
        sections(["next_class", "upcoming_classes", "teachers", "news", "pricing"]),
        sections(["upcoming_classes", "teachers", "news", "pricing"]),
        sections([*OLD_SECTIONS[:3], "introduction"]),
    ):
        with pytest.raises(PlanningProblem) as caught:
            validate_home_sections(invalid)
        assert caught.value.code == "appearance.home_sections_invalid"


def test_stored_four_key_home_sections_are_normalised_on_read() -> None:
    assert [e["key"] for e in normalise_home_sections(sections(OLD_SECTIONS))] == [
        "next_class",
        "upcoming_classes",
        "teachers",
        "pricing",
        "news",
        "practical_info",
    ]


def test_route_keys_outside_fixed_keys_are_dropped() -> None:
    resolved = resolve_menu([route("home"), route("faq"), route("pricing")], [])
    assert "faq" not in keys(resolved)
