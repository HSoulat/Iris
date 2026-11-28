"""Header menu, announcement, and footer validation (feature 007, US12, T124). No database."""

from uuid import UUID, uuid4

import pytest

from studio.api.errors import PlanningProblem
from studio.domain.appearance import (
    DEFAULT_COLOUR_SETTINGS,
    footer_media_ids,
    iris_default_values,
    validate_announcement,
    validate_footer,
    validate_menu,
)

PAGE = uuid4()


def refused(call, *args) -> PlanningProblem:
    with pytest.raises(PlanningProblem) as problem:
        call(*args)
    assert problem.value.status_code == 422
    return problem.value


def where(problem: PlanningProblem) -> tuple[str | None, str | None]:
    return problem.code, problem.field


def route(name: str, visible: bool = True, **extra) -> dict:
    return {"kind": "route", "id": name, "visible": visible, **extra}


def external(url: str = "https://example.org", label: dict | None = None, **extra) -> dict:
    return {
        "kind": "external",
        "id": str(uuid4()),
        "url": url,
        "visible": True,
        "label": label or {"fr": "Blog", "en": None},
        **extra,
    }


BASE = [route("home"), route("schedule")]


# --- Menu ------------------------------------------------------------------------------------


def test_menu_keeps_the_007_shape_labels_and_order() -> None:
    entries = [
        route("teachers", False, label={"fr": "Profs", "en": "Coaches"}),
        {"kind": "page", "id": str(PAGE), "visible": True},
        *BASE,
        external(),
    ]
    saved = validate_menu(entries, {PAGE})
    assert [(e["kind"], e["id"]) for e in saved] == [(e["kind"], e["id"]) for e in entries]
    assert saved[0]["label"] == {"fr": "Profs", "en": "Coaches"} and saved[0]["visible"] is False
    assert saved[-1]["url"] == "https://example.org"
    # Unpublished pages are still dropped, not refused.
    gone = {"kind": "page", "id": str(uuid4()), "visible": True}
    assert [e["id"] for e in validate_menu([*BASE, gone], {PAGE})] == ["home", "schedule"]


def test_menu_refuses_the_005_shape_and_malformed_entries() -> None:
    for entry in (
        {"key": "home", "visible": True},
        route("blog"),
        {"kind": "page", "id": "not-a-uuid", "visible": True},
        {"kind": "external", "id": "not-a-uuid", "url": "https://a.b", "visible": True},
        {"kind": "route", "id": "news", "visible": "yes"},
        external(label={"fr": "", "en": None}),
        {**route("news"), "extra": 1},
    ):
        problem = refused(validate_menu, [entry], {PAGE})
        assert where(problem) == ("appearance.menu_invalid", "menu[0]")
    duplicate = refused(validate_menu, [route("news"), route("news")], {PAGE})
    assert where(duplicate) == ("appearance.menu_invalid", "menu[1]")


def test_menu_labels_are_limited_to_24_characters() -> None:
    ok = route("news", label={"fr": "x" * 24, "en": "y" * 24})
    assert validate_menu([*BASE, ok], set())[2]["label"] == {"fr": "x" * 24, "en": "y" * 24}
    too_long = [*BASE, route("news", label={"fr": "x" * 25, "en": None})]
    assert where(refused(validate_menu, too_long, set())) == ("label_too_long", "menu[2].label.fr")
    english = [*BASE, route("news", label={"fr": "ok", "en": "y" * 25})]
    assert where(refused(validate_menu, english, set())) == ("label_too_long", "menu[2].label.en")


def test_menu_allows_six_external_entries_not_seven() -> None:
    six = [*BASE, *(external() for _ in range(6))]
    assert len(validate_menu(six, set())) == 8
    problem = refused(validate_menu, [*six, external()], set())
    assert where(problem) == ("too_many_items", "menu")


def test_home_and_schedule_cannot_be_left_out() -> None:
    for name, other in (("home", "schedule"), ("schedule", "home")):
        problem = refused(validate_menu, [route(other), route("news")], set())
        assert where(problem) == ("locked_entry", "menu"), name


def test_home_and_schedule_stay_visible() -> None:
    for name in ("home", "schedule"):
        problem = refused(validate_menu, [route(name, False)], set())
        assert where(problem) == ("locked_entry", "menu[0].visible")


def test_menu_urls_follow_the_scheme_and_length_rules() -> None:
    for url in ("http://example.org", "javascript:alert(1)", "/relative"):
        problem = refused(validate_menu, [*BASE, external(url)], set())
        assert where(problem) == ("link_scheme_not_allowed", "menu[2].url")
    for url in ("mailto:hi@example.org", "tel:+33102030405"):
        assert validate_menu([*BASE, external(url)], set())[2]["url"] == url
    at_limit = "https://example.org/" + "a" * 480
    assert len(at_limit) == 500 and validate_menu([*BASE, external(at_limit)], set())
    problem = refused(validate_menu, [*BASE, external(at_limit + "a")], set())
    assert (problem.code, problem.field) == (None, "menu[2].url")


# --- Announcement ----------------------------------------------------------------------------


def test_announcement_none_and_valid() -> None:
    assert validate_announcement(None) is None
    saved = validate_announcement(
        {
            "text": {"fr": "Fermé le 1er mai", "en": ""},
            "url": "/news",
            "startsOn": "2026-04-28",
            "endsOn": "2026-05-02",
        }
    )
    assert saved == {
        "text": {"fr": "Fermé le 1er mai", "en": None},
        "url": "/news",
        "startsOn": "2026-04-28",
        "endsOn": "2026-05-02",
    }
    same_day = {"text": {"fr": "x"}, "startsOn": "2026-05-01", "endsOn": "2026-05-01"}
    assert validate_announcement(same_day)["endsOn"] == "2026-05-01"
    assert validate_announcement({"text": {"fr": "x"}})["url"] is None


def test_announcement_text_is_limited_to_140_characters() -> None:
    assert validate_announcement({"text": {"fr": "x" * 140, "en": "y" * 140}})
    problem = refused(validate_announcement, {"text": {"fr": "x" * 141}})
    assert where(problem) == ("label_too_long", "announcement.text.fr")
    problem = refused(validate_announcement, {"text": {"fr": "x", "en": "y" * 141}})
    assert where(problem) == ("label_too_long", "announcement.text.en")


def test_announcement_dates_and_links() -> None:
    problem = refused(
        validate_announcement,
        {"text": {"fr": "x"}, "startsOn": "2026-05-02", "endsOn": "2026-05-01"},
    )
    assert where(problem) == ("announcement_dates_invalid", "announcement.endsOn")
    for url in ("http://example.org", "//evil.example", "mailto:a@b.c"):
        problem = refused(validate_announcement, {"text": {"fr": "x"}, "url": url})
        assert where(problem) == ("link_scheme_not_allowed", "announcement.url")
    assert validate_announcement({"text": {"fr": "x"}, "url": "https://example.org"})
    long_url = "https://example.org/" + "a" * 481
    problem = refused(validate_announcement, {"text": {"fr": "x"}, "url": long_url})
    assert (problem.code, problem.field) == (None, "announcement.url")
    exact = "https://example.org/" + "a" * 480
    assert validate_announcement({"text": {"fr": "x"}, "url": exact})["url"] == exact
    assert refused(validate_announcement, {"text": {"fr": ""}}).field == "announcement.text.fr"
    assert refused(validate_announcement, {"text": {"fr": "x"}, "bad": 1})


# --- Footer ----------------------------------------------------------------------------------


def link(url: str = "https://example.org", label: str = "Site") -> dict:
    return {"kind": "external", "url": url, "label": {"fr": label, "en": None}}


def column(title: str = "Infos", links: list | None = None) -> dict:
    return {"title": {"fr": title, "en": None}, "links": links if links is not None else []}


def test_footer_none_and_full_footer_are_normalised() -> None:
    assert validate_footer(None, {PAGE}) is None
    saved = validate_footer(
        {
            "text": {"fr": "<p>Bienvenue <script>x</script></p>", "en": None},
            "columns": [
                column(
                    links=[
                        {"kind": "page", "pageId": str(PAGE)},
                        {"kind": "route", "route": "teachers"},
                        link("mailto:hi@example.org"),
                        link("tel:+33102030405"),
                    ]
                )
            ],
            "social": [{"network": "instagram", "url": "https://instagram.com/x"}],
            "showAddress": True,
        },
        {PAGE},
    )
    assert saved["text"]["fr"] == "<p>Bienvenue x</p>" or "<script" not in saved["text"]["fr"]
    assert saved["text"]["en"] is None
    assert [item["kind"] for item in saved["columns"][0]["links"]] == [
        "page",
        "route",
        "external",
        "external",
    ]
    assert (saved["showAddress"], saved["showContact"], saved["showHours"]) == (True, False, False)
    assert validate_footer({}, set()) == {
        "text": None,
        "columns": [],
        "social": [],
        "showAddress": False,
        "showContact": False,
        "showHours": False,
    }


def test_footer_counts() -> None:
    assert validate_footer({"columns": [column() for _ in range(3)]}, set())
    problem = refused(validate_footer, {"columns": [column() for _ in range(4)]}, set())
    assert where(problem) == ("too_many_items", "footer.columns")
    assert validate_footer({"columns": [column(links=[link()] * 8)]}, set())
    problem = refused(validate_footer, {"columns": [column(), column(links=[link()] * 9)]}, set())
    assert where(problem) == ("too_many_items", "footer.columns[1].links")
    social = [{"network": "youtube", "url": "https://youtube.com/x"}]
    assert validate_footer({"social": social * 8}, set())
    problem = refused(validate_footer, {"social": social * 9}, set())
    assert where(problem) == ("too_many_items", "footer.social")


def test_footer_titles_and_labels_are_limited_to_40_characters() -> None:
    assert validate_footer({"columns": [column("x" * 40, [link(label="y" * 40)])]}, set())
    problem = refused(validate_footer, {"columns": [column(), column("x" * 41)]}, set())
    assert where(problem) == ("label_too_long", "footer.columns[1].title.fr")
    long_label = {"columns": [column(links=[link(), link(label="y" * 41)])]}
    problem = refused(validate_footer, long_label, set())
    assert where(problem) == ("label_too_long", "footer.columns[0].links[1].label.fr")


def test_footer_links_accept_only_allowed_schemes_and_known_targets() -> None:
    for url in ("http://example.org", "javascript:alert(1)", "/site-path", "ftp://x"):
        footer = {"columns": [column(), column(links=[link(url)])]}
        problem = refused(validate_footer, footer, set())
        assert where(problem) == ("link_scheme_not_allowed", "footer.columns[1].links[0].url")
    for bad in (
        {"kind": "route", "route": "blog"},
        {"kind": "page", "pageId": "nope"},
        {"kind": "video", "url": "https://a.b"},
    ):
        problem = refused(validate_footer, {"columns": [column(links=[bad])]}, set())
        assert problem.code is None
        assert problem.field == "footer.columns[0].links[0]"
    # A page that is no longer published is dropped, not refused.
    gone = {"columns": [column(links=[{"kind": "page", "pageId": str(uuid4())}, link()])]}
    assert len(validate_footer(gone, {PAGE})["columns"][0]["links"]) == 1


def test_footer_social_links() -> None:
    problem = refused(
        validate_footer, {"social": [{"network": "myspace", "url": "https://a.b"}]}, set()
    )
    assert problem.field == "footer.social[0].network"
    social = [{"network": "tiktok", "url": "https://a.b"}] * 2
    social.append({"network": "whatsapp", "url": "http://a.b"})
    problem = refused(validate_footer, {"social": social}, set())
    assert where(problem) == ("link_scheme_not_allowed", "footer.social[2].url")
    exact = "https://example.org/" + "a" * 480
    assert validate_footer({"social": [{"network": "linkedin", "url": exact}]}, set())
    over = [{"network": "linkedin", "url": "https://a.b"}] * 2
    over.append({"network": "linkedin", "url": exact + "a"})
    problem = refused(validate_footer, {"social": over}, set())
    assert (problem.code, problem.field) == (None, "footer.social[2].url")


def test_footer_social_enabled_round_trips_and_is_optional() -> None:
    social = [
        {"network": "instagram", "url": "https://a.b/x", "enabled": False},
        {"network": "facebook", "url": "https://a.b/y", "enabled": True},
        {"network": "youtube", "url": "https://a.b/z"},
    ]
    saved = validate_footer({"social": social}, set())
    assert saved["social"] == social


def test_footer_social_enabled_must_be_a_boolean() -> None:
    for bad in ("false", 0, 1, None):
        item = {"network": "instagram", "url": "https://a.b/x", "enabled": bad}
        problem = refused(validate_footer, {"social": [item]}, set())
        assert problem.field == "footer.social[0].enabled"


def test_footer_text_is_cleaned_limited_and_scanned_for_images() -> None:
    media = uuid4()
    html = f'<p>Hi</p><img data-media-id="{media}" alt="a"><script>alert(1)</script>'
    saved = validate_footer({"text": {"fr": html, "en": "<p onclick='x'>Hello</p>"}}, set())
    assert "<script" not in saved["text"]["fr"] and "onclick" not in saved["text"]["en"]
    assert footer_media_ids(saved) == [media]
    assert footer_media_ids(None) == [] and footer_media_ids({"text": None}) == []
    other = uuid4()
    both = {
        "text": {"fr": f'<img data-media-id="{media}">', "en": f'<img data-media-id="{other}">'}
    }
    assert set(footer_media_ids(validate_footer(both, set()))) == {media, other}
    assert all(isinstance(item, UUID) for item in footer_media_ids(validate_footer(both, set())))

    exact = "<p>" + "x" * 1993 + "</p>"
    assert len(exact) == 2000 and validate_footer({"text": {"fr": exact}}, set())
    problem = refused(validate_footer, {"text": {"fr": exact + "x"}}, set())
    assert (problem.code, problem.field) == (None, "footer.text.fr")
    bad = {"text": {"fr": '<a href="javascript:alert(1)">x</a>'}}
    assert where(refused(validate_footer, bad, set())) == (
        "link_scheme_not_allowed",
        "footer.text.fr",
    )


def test_locked_footer_links_cannot_be_removed_or_renamed() -> None:
    # Terms, privacy, Source code, and About are drawn by the client and never stored, so a
    # footer that tries to carry (remove or rename) them gets `locked_entry` on its path.
    for key in ("lockedLinks", "terms", "privacy", "sourceCode", "about"):
        problem = refused(validate_footer, {key: {"fr": "Autre"}}, set())
        assert where(problem) == ("locked_entry", f"footer.{key}")
    # Other unknown keys keep the generic refusal.
    assert where(refused(validate_footer, {"bogus": 1}, set())) == (None, "footer")


def test_footer_link_urls_are_limited_to_500_characters() -> None:
    exact = "https://example.org/" + "a" * 480
    assert len(exact) == 500
    assert validate_footer({"columns": [column(), column(links=[link(exact)])]}, set())
    over = {"columns": [column(), column(links=[link(), link(exact + "a")])]}
    problem = refused(validate_footer, over, set())
    assert where(problem) == (None, "footer.columns[1].links[1].url")


# Feature 010 (T009): the default footer is the main colour.


def test_default_footer_colour_is_main() -> None:
    assert iris_default_values()["footer_color"] == "main"
    assert iris_default_values("balanced")["footer_color"] == "main"
    assert DEFAULT_COLOUR_SETTINGS["footer_color"] == "main"
    assert DEFAULT_COLOUR_SETTINGS["header_color"] == "neutral"


def test_default_published_tokens_have_the_green_footer() -> None:
    tokens = iris_default_values()["tokens"]
    assert (tokens["light"]["footer-bg"], tokens["light"]["footer-ink"]) == ("#243329", "#f7f5f0")
    assert (tokens["dark"]["footer-bg"], tokens["dark"]["footer-ink"]) == ("#0f1511", "#ede9e1")


def test_a_saved_neutral_footer_stays_neutral() -> None:
    from studio.domain import palette

    tokens = palette.preset_tokens("iris", "#D4A373", "balanced", "neutral", "neutral")
    assert tokens["light"]["footer-bg"] == tokens["light"]["surface"]
