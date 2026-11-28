"""Palette derivation, contrast checks, and suggestions (feature 005, research §3; T006, T028)."""

import itertools
import re
from pathlib import Path

import pytest

from studio.domain.palette import (
    IRIS_TOKENS,
    PRESETS,
    ROLE_NAMES,
    TOKEN_NAMES,
    check_tokens,
    contrast,
    derive_palette,
    parse_hex,
    preset_tokens,
    suggest,
    to_oklch,
)

GLOBAL_CSS = Path(__file__).parents[3] / "apps" / "client" / "global.css"


def _css_all(theme: str) -> dict[str, str]:
    css = GLOBAL_CSS.read_text()
    start = css.index(f"@variant {theme} {{")
    block = css[start : css.index("\n    }", start)]
    return dict(re.findall(r"--color-([a-z-]+):\s*(#[0-9a-fA-F]{6})\s*;", block))


def _css_tokens(theme: str) -> dict[str, str]:
    css = GLOBAL_CSS.read_text()
    start = css.index(f"@variant {theme} {{")
    block = css[start : css.index("}", start)]
    tokens = dict(re.findall(r"--color-([a-z-]+):\s*(#[0-9a-fA-F]{6})\s*;", block))
    # Feature 007 adds role tokens (badge-*, *-soft, page-header-bg, ...) to global.css
    # before the palette derives them (007 T132/T138); compare the 005 tokens only.
    return {name: tokens[name] for name in TOKEN_NAMES if name in tokens}


@pytest.mark.parametrize("theme", ["light", "dark"])
def test_iris_preset_is_a_literal_copy_of_global_css(theme: str) -> None:
    assert IRIS_TOKENS[theme] == _css_tokens(theme)
    assert set(IRIS_TOKENS[theme]) == set(TOKEN_NAMES)


def test_iris_tokens_pass_every_check() -> None:
    checks = check_tokens(IRIS_TOKENS)
    assert len(checks) == 42
    assert len({check.id for check in checks}) == 42
    assert all(check.passes for check in checks)
    by_id = {check.id: check for check in checks}
    assert by_id["light.primary.on_surface"].required == 4.5
    assert by_id["light.primary.boundary_on_surface"].required == 3
    assert by_id["dark.on_primary.on_primary"].required == 4.5
    assert by_id["light.ring.boundary_on_card"].ratio == round(
        by_id["light.ring.boundary_on_card"].ratio, 2
    )


def test_contrast_matches_wcag() -> None:
    assert contrast("#ffffff", "#000000") == pytest.approx(21.0)
    assert contrast("#777777", "#777777") == pytest.approx(1.0)


def test_presets_have_names_and_pass_every_check() -> None:
    assert set(PRESETS) == {"iris", "ocean", "terracotta", "lavender", "slate"}
    for preset in PRESETS.values():
        assert preset.name_fr and preset.name_en
        failing = [check.id for check in check_tokens(preset_tokens(preset.id)) if not check.passes]
        assert failing == [], preset.id


def test_derivation_keeps_the_entered_colours_in_light() -> None:
    tokens = derive_palette("#1f5f7a", "#b4532a")
    assert tokens["light"]["primary"] == "#1f5f7a"
    assert tokens["light"]["accent"] == "#b4532a"
    assert tokens["light"]["ring"] == tokens["light"]["primary"]
    assert tokens["dark"]["ring"] == tokens["dark"]["primary"]
    dark_l, _, dark_h = to_oklch(tokens["dark"]["primary"])
    assert dark_l >= 0.735
    assert abs(dark_h - to_oklch("#1f5f7a")[2]) <= 2
    for theme in ("light", "dark"):
        assert abs(to_oklch(tokens[theme]["danger"])[2] - 27) <= 15
        assert abs(to_oklch(tokens[theme]["success"])[2] - 145) <= 15
        assert set(tokens[theme]) == set(TOKEN_NAMES) | set(ROLE_NAMES)


def test_very_dark_main_colour_is_lightened_for_dark() -> None:
    failing = [c.id for c in check_tokens(derive_palette("#000000", "#b4532a")) if not c.passes]
    assert failing == []


def test_near_white_main_fails_and_gets_the_nearest_compliant_shade() -> None:
    failing = {c.id for c in check_tokens(derive_palette("#f4f4f4", "#b4532a")) if not c.passes}
    assert "light.primary.on_surface" in failing
    suggestion = suggest("#f4f4f4", "#b4532a")
    assert set(suggestion) == {"main"}
    fixed = check_tokens(derive_palette(suggestion["main"], "#b4532a"))
    assert all(check.passes for check in fixed)
    # The closest passing lightness: one 0.005 step lighter does not pass any more.
    lightness, chroma, hue = to_oklch(suggestion["main"])
    from studio.domain.palette import from_oklch

    lighter = from_oklch(lightness + 0.006, chroma, hue)
    assert not all(c.passes for c in check_tokens(derive_palette(lighter, "#b4532a")))


def test_suggestions_cover_each_failing_colour() -> None:
    suggestion = suggest("#888888", "#888888")
    assert set(suggestion) == {"main", "accent"}
    tokens = derive_palette(suggestion["main"], suggestion["accent"])
    assert all(check.passes for check in check_tokens(tokens))
    assert suggest("#1f5f7a", "#b4532a") == {}


@pytest.mark.parametrize("value", ["", "#12", "red", "#12345678", "#gggggg", None])
def test_invalid_colours_are_refused(value) -> None:
    with pytest.raises(ValueError):
        parse_hex(value)


def test_hex_is_normalised() -> None:
    assert parse_hex("#ABC") == "#aabbcc"
    assert parse_hex(" #1F5F7A ") == "#1f5f7a"


def test_derivation_is_deterministic() -> None:
    assert derive_palette("#5b4b8a", "#a8476d") == derive_palette("#5B4B8A", "#A8476D")


# ---------------------------------------------------------------------------------------------
# Feature 007 colour roles (T132, R10)

# The Iris base tokens of feature 010 (research R11); the 005/007 snapshot tests now pin these.
SNAPSHOT = {
    "light": {
        "surface": "#f7f5f0",
        "card": "#ffffff",
        "ink": "#243329",
        "muted": "#526356",
        "primary": "#243329",
        "on-primary": "#ffffff",
        "accent": "#9c5b42",
        "success": "#2f6b3f",
        "warning": "#8a5a00",
        "danger": "#a63a32",
        "divider": "#ded8cb",
        "input-border": "#8f8576",
        "ring": "#243329",
    },
    "dark": {
        "surface": "#161d18",
        "card": "#1f2822",
        "ink": "#ede9e1",
        "muted": "#b3bdb5",
        "primary": "#a9c7b2",
        "on-primary": "#161d18",
        "accent": "#e0a487",
        "success": "#7fc48f",
        "warning": "#e0b45c",
        "danger": "#f08a80",
        "divider": "#2f3a33",
        "input-border": "#7a867d",
        "ring": "#a9c7b2",
    },
}
INTENSITIES = ("subtle", "balanced", "vivid")
CHOICES = ("neutral", "main", "accent", "secondary")
# Subtle: every role is an alias of a pre-007 token (documented in palette.py).
SUBTLE_ALIASES = {
    "secondary": "accent",
    "on-secondary": "on-primary",
    "primary-soft": "card",
    "accent-soft": "card",
    "secondary-soft": "card",
    "header-bg": "surface",
    "header-ink": "ink",
    "footer-bg": "surface",
    "footer-ink": "ink",
    "page-header-bg": "surface",
    "section-bg": "surface",
    "card-highlight": "card",
    "menu-icon": "ink",
    "badge-info-bg": "card",
    "badge-info-ink": "primary",
    "badge-success-bg": "card",
    "badge-success-ink": "success",
    "badge-warning-bg": "card",
    "badge-warning-ink": "warning",
    "badge-danger-bg": "card",
    "badge-danger-ink": "danger",
}


def test_role_names_are_the_contract_list() -> None:
    assert set(ROLE_NAMES) == set(SUBTLE_ALIASES)
    assert not set(ROLE_NAMES) & set(TOKEN_NAMES)


@pytest.mark.parametrize("theme", ["light", "dark"])
def test_snapshot_is_the_r11_iris_literal(theme: str) -> None:
    assert SNAPSHOT[theme] == IRIS_TOKENS[theme]


@pytest.mark.parametrize("theme", ["light", "dark"])
def test_sc020_iris_at_subtle_equals_the_r11_snapshot(theme: str) -> None:
    tokens = preset_tokens("iris", intensity="subtle")[theme]
    assert {name: tokens[name] for name in TOKEN_NAMES} == SNAPSHOT[theme]
    for role, alias in SUBTLE_ALIASES.items():
        assert tokens[role] == SNAPSHOT[theme][alias], role


@pytest.mark.parametrize("preset_id", sorted(PRESETS))
def test_subtle_resolves_every_role_to_todays_token(preset_id: str) -> None:
    tokens = preset_tokens(preset_id, intensity="subtle")
    for theme in ("light", "dark"):
        for role, alias in SUBTLE_ALIASES.items():
            assert tokens[theme][role] == tokens[theme][alias], (theme, role)


def test_balanced_adds_header_band_menu_icons_badges_sections_and_highlights() -> None:
    subtle = preset_tokens("ocean", intensity="subtle")
    balanced = preset_tokens("ocean", intensity="balanced")
    for theme in ("light", "dark"):
        for role in (
            "page-header-bg",
            "section-bg",
            "card-highlight",
            "menu-icon",
            "primary-soft",
            "accent-soft",
            "secondary-soft",
            "badge-info-bg",
            "badge-success-bg",
            "badge-warning-bg",
            "badge-danger-bg",
        ):
            assert balanced[theme][role] != subtle[theme][role], (theme, role)
        assert balanced[theme]["page-header-bg"] == balanced[theme]["primary-soft"]
        assert balanced[theme]["card-highlight"] == balanced[theme]["primary-soft"]
        # The sand band is a neutral, not the tint of a studio colour.
        assert balanced[theme]["section-bg"] != balanced[theme]["primary-soft"]


@pytest.mark.parametrize("preset_id", sorted(PRESETS))
def test_vivid_deepens_page_header_sections_and_card_highlights(preset_id: str) -> None:
    balanced = preset_tokens(preset_id, intensity="balanced")
    vivid = preset_tokens(preset_id, intensity="vivid")
    for theme in ("light", "dark"):
        for role in ("section-bg", "page-header-bg", "card-highlight"):
            assert vivid[theme][role] != balanced[theme][role], (preset_id, theme, role)
        assert vivid[theme]["card-highlight"] == vivid[theme]["accent-soft"]
        assert vivid[theme]["page-header-bg"] == vivid[theme]["section-bg"]
        assert vivid[theme]["page-header-bg"] == vivid[theme]["primary-soft"]


@pytest.mark.parametrize("theme", ["light", "dark"])
def test_iris_subtle_aliases_every_role_but_the_header_and_footer_choice(theme: str) -> None:
    tokens = preset_tokens("iris", "#d4a373", "subtle", "neutral", "main")[theme]
    for role, alias in SUBTLE_ALIASES.items():
        if role.startswith("footer-"):
            continue
        assert tokens[role] == tokens[alias], role
    assert tokens["footer-bg"] == R11_ROLES[theme]["footer-bg"]
    assert tokens["section-bg"] == tokens["surface"]


@pytest.mark.parametrize("theme", ["light", "dark"])
def test_iris_balanced_keeps_todays_literal_look(theme: str) -> None:
    tokens = preset_tokens("iris", "#d4a373", "balanced", "neutral", "main")[theme]
    assert tokens["section-bg"] == R11_ROLES[theme]["section-bg"]
    assert tokens["card-highlight"] == R11_ROLES[theme]["card-highlight"]
    assert tokens["badge-info-bg"] != tokens["card"]


@pytest.mark.parametrize("preset_id", sorted(PRESETS))
@pytest.mark.parametrize("intensity", INTENSITIES)
def test_contrast_holds_at_each_level_with_the_default_header_and_footer(
    preset_id: str, intensity: str
) -> None:
    tokens = preset_tokens(preset_id, intensity=intensity, header="neutral", footer="main")
    checks = check_tokens(tokens, intensity=intensity, header="neutral", footer="main")
    assert [c.id for c in checks if not c.passes] == []
    if intensity != "subtle":
        ids = {c.id for c in checks}
        assert {"light.ink.on_section_bg", "dark.ink.on_card_highlight"} <= ids


def test_secondary_is_derived_from_main_and_accent_when_empty() -> None:
    derived = derive_palette("#1f5f7a", "#b4532a", None)
    assert derived == derive_palette("#1F5F7A", "#B4532A", None, "balanced", "neutral", "neutral")
    assert derived["light"]["secondary"] not in ("#1f5f7a", "#b4532a")
    explicit = derive_palette("#1f5f7a", "#b4532a", "#2e7d6b")
    assert explicit["light"]["secondary"] == "#2e7d6b"
    assert explicit["light"]["secondary-soft"] != derived["light"]["secondary-soft"]


def test_header_and_footer_choices_pick_their_colour_with_readable_ink() -> None:
    tokens = derive_palette("#1f5f7a", "#b4532a", "#2e7d6b", header="main", footer="secondary")
    assert tokens["light"]["header-bg"] == "#1f5f7a"
    assert tokens["light"]["footer-bg"] == "#2e7d6b"
    for theme in ("light", "dark"):
        for part in ("header", "footer"):
            assert contrast(tokens[theme][f"{part}-ink"], tokens[theme][f"{part}-bg"]) >= 4.5
    neutral = derive_palette("#1f5f7a", "#b4532a")
    assert neutral["light"]["header-bg"] == neutral["light"]["surface"]


def test_every_preset_has_a_secondary_colour() -> None:
    for preset in PRESETS.values():
        assert parse_hex(preset.secondary) == preset.secondary, preset.id
        assert preset.secondary not in (preset.main, preset.accent)


def test_checks_cover_the_saved_combination_only() -> None:
    tokens = preset_tokens("ocean", intensity="vivid", header="main", footer="neutral")
    base = {c.id for c in check_tokens(tokens)}
    assert len(base) == 42
    subtle = {
        c.id for c in check_tokens(tokens, intensity="subtle", header="main", footer="neutral")
    }
    balanced = {
        c.id for c in check_tokens(tokens, intensity="balanced", header="main", footer="neutral")
    }
    vivid = {c.id for c in check_tokens(tokens, intensity="vivid", header="main", footer="neutral")}
    assert base < subtle < balanced <= vivid
    assert "light.header_ink.on_header_bg" in subtle
    assert "light.footer_ink.on_footer_bg" in subtle
    assert "light.ink.on_primary_soft" in balanced
    assert "light.ink.on_accent_soft" in balanced
    assert "light.ink.on_secondary_soft" in balanced
    assert "light.badge_danger_ink.on_badge_danger_bg" in balanced
    assert "light.menu_icon.boundary_on_surface" in balanced
    assert "light.ink.on_section_bg" not in subtle
    assert "light.ink.on_section_bg" in balanced
    assert "light.ink.on_section_bg" in vivid
    assert "light.ink.on_card_highlight" in vivid


@pytest.mark.parametrize(
    ("preset_id", "intensity", "header", "footer"),
    list(itertools.product(sorted(PRESETS), INTENSITIES, CHOICES, CHOICES)),
)
def test_sc020_presets_pass_every_intensity_header_and_footer_choice(
    preset_id: str, intensity: str, header: str, footer: str
) -> None:
    tokens = preset_tokens(preset_id, intensity=intensity, header=header, footer=footer)
    checks = check_tokens(tokens, intensity=intensity, header=header, footer=footer)
    failing = [c.id for c in checks if not c.passes]
    assert failing == []
    assert all(set(tokens[theme]) == set(TOKEN_NAMES) | set(ROLE_NAMES) for theme in tokens)


def test_a_failing_custom_combination_names_the_pair_and_offers_a_shade() -> None:
    options = {"intensity": "balanced", "header": "main", "footer": "neutral"}
    tokens = derive_palette("#f4f4f4", "#b4532a", None, **options)
    failing = {
        (c.foreground, c.background) for c in check_tokens(tokens, **options) if not c.passes
    }
    assert ("menu-icon", "surface") in failing
    assert ("primary", "surface") in failing
    shade = suggest("#f4f4f4", "#b4532a", None, **options)
    assert set(shade) == {"main"}
    fixed = derive_palette(shade["main"], "#b4532a", None, **options)
    assert all(c.passes for c in check_tokens(fixed, **options))


def test_suggest_ignores_colours_whose_checks_pass() -> None:
    options = {"intensity": "vivid", "header": "secondary", "footer": "main"}
    assert suggest("#1f5f7a", "#b4532a", "#2e7d6b", **options) == {}


# ---------------------------------------------------------------------------------------------
# Feature 010 (T007): the design palette of research R11

R11_ROLES = {
    "light": {
        "secondary": "#d4a373",
        "on-secondary": "#243329",
        "section-bg": "#efece4",
        "page-header-bg": "#efece4",
        "secondary-soft": "#efece4",
        "primary-soft": "#ffffff",
        "accent-soft": "#ffffff",
        "card-highlight": "#ffffff",
        "header-bg": "#f7f5f0",
        "header-ink": "#243329",
        "footer-bg": "#243329",
        "footer-ink": "#f7f5f0",
        "menu-icon": "#243329",
    },
    "dark": {
        "secondary": "#d4a373",
        "on-secondary": "#161d18",
        "section-bg": "#26302a",
        "page-header-bg": "#26302a",
        "secondary-soft": "#26302a",
        "primary-soft": "#1f2822",
        "accent-soft": "#1f2822",
        "card-highlight": "#1f2822",
        "header-bg": "#161d18",
        "header-ink": "#ede9e1",
        "footer-bg": "#0f1511",
        "footer-ink": "#ede9e1",
        "menu-icon": "#ede9e1",
    },
}


@pytest.mark.parametrize("theme", ["light", "dark"])
def test_iris_tokens_are_the_r11_values_and_match_global_css(theme: str) -> None:
    assert IRIS_TOKENS[theme] == SNAPSHOT[theme]
    assert _css_tokens(theme) == {k: v for k, v in SNAPSHOT[theme].items()}


def test_iris_preset_colours_are_the_r11_values() -> None:
    iris = PRESETS["iris"]
    assert (iris.main, iris.accent, iris.secondary) == ("#243329", "#9c5b42", "#d4a373")


def test_other_presets_are_unchanged() -> None:
    assert {k: (p.main, p.accent, p.secondary) for k, p in PRESETS.items() if k != "iris"} == {
        "ocean": ("#1f5f7a", "#b4532a", "#2e7d6b"),
        "terracotta": ("#9a4128", "#2f5d62", "#b07a2a"),
        "lavender": ("#5b4b8a", "#a8476d", "#2f6f73"),
        "slate": ("#3d4a5c", "#8a5a00", "#6b7f99"),
    }
    assert all(p.roles is None and p.tokens is None for k, p in PRESETS.items() if k != "iris")


@pytest.mark.parametrize("theme", ["light", "dark"])
def test_iris_preset_roles_are_the_r11_literals_and_match_global_css(theme: str) -> None:
    roles = PRESETS["iris"].roles
    assert roles is not None
    assert roles[theme] == R11_ROLES[theme]
    css = _css_all(theme)
    for name, value in R11_ROLES[theme].items():
        assert css[name].lower() == value, name


@pytest.mark.parametrize("intensity", ["balanced"])
@pytest.mark.parametrize("theme", ["light", "dark"])
def test_iris_with_neutral_header_and_main_footer_uses_literal_roles(
    intensity: str, theme: str
) -> None:
    tokens = preset_tokens("iris", "#d4a373", intensity, "neutral", "main")[theme]
    for name, value in R11_ROLES[theme].items():
        assert tokens[name] == value, name
    assert {n: tokens[n] for n in TOKEN_NAMES} == SNAPSHOT[theme]
    assert set(tokens) == set(TOKEN_NAMES) | set(ROLE_NAMES)


@pytest.mark.parametrize(
    ("intensity", "header", "footer"),
    [
        ("vivid", "neutral", "main"),
        ("balanced", "main", "main"),
        ("balanced", "neutral", "neutral"),
        ("subtle", "neutral", "accent"),
    ],
)
def test_other_combinations_keep_deriving_roles(intensity: str, header: str, footer: str) -> None:
    tokens = preset_tokens("iris", "#d4a373", intensity, header, footer)
    assert tokens["light"]["secondary"] != "#d4a373" or intensity != "subtle"
    assert tokens["light"]["section-bg"] != "#efece4"
    assert tokens["dark"]["section-bg"] != "#26302a"


@pytest.mark.parametrize("theme", ["light", "dark"])
def test_iris_literal_roles_pass_the_server_checks(theme: str) -> None:
    tokens = preset_tokens("iris", "#d4a373", "balanced", "neutral", "main")
    assert all(check.passes for check in check_tokens(tokens) if check.id.startswith(theme))


# T167: dark large fills stay quiet; light section band differs from the surface.
@pytest.mark.parametrize("main", ["#2f6fb5", "#e8c547", "#d94f4f"])
@pytest.mark.parametrize("footer", ["main", "accent", "secondary"])
def test_dark_footer_is_a_deep_tint_with_readable_ink(main: str, footer: str) -> None:
    dark = derive_palette(main, "#d9a441", None, "balanced", "neutral", footer)["dark"]
    assert to_oklch(dark["footer-bg"])[0] < 0.3
    assert to_oklch(dark["footer-bg"])[0] < to_oklch(dark["primary"])[0] - 0.2
    assert contrast(dark["footer-ink"], dark["footer-bg"]) >= 4.5


# T173: the dark header gets the same deep tint as the dark footer.
@pytest.mark.parametrize("main", ["#2f6fb5", "#e8c547", "#d94f4f"])
@pytest.mark.parametrize("header", ["main", "accent", "secondary"])
def test_dark_header_is_a_deep_tint_with_readable_ink(main: str, header: str) -> None:
    dark = derive_palette(main, "#d9a441", None, "balanced", header, "neutral")["dark"]
    lightness, chroma, _ = to_oklch(dark["header-bg"])
    assert abs(lightness - 0.24) <= 0.02
    assert chroma <= 0.075
    assert contrast(dark["header-ink"], dark["header-bg"]) >= 4.5


def test_light_header_still_uses_the_chosen_colour() -> None:
    light = derive_palette("#2f6fb5", "#d9a441", None, "balanced", "main", "neutral")["light"]
    assert light["header-bg"] == light["primary"]


@pytest.mark.parametrize("theme", ["light", "dark"])
def test_neutral_header_is_the_surface(theme: str) -> None:
    tokens = derive_palette("#2f6fb5", "#d9a441", None, "balanced", "neutral", "main")[theme]
    assert tokens["header-bg"] == tokens["surface"]
    assert tokens["header-ink"] == tokens["ink"]


def test_light_footer_still_uses_the_chosen_colour() -> None:
    light = derive_palette("#2f6fb5", "#d9a441", None, "balanced", "neutral", "main")["light"]
    assert light["footer-bg"] == light["primary"]


@pytest.mark.parametrize("main", ["#2f6fb5", "#2f6b4f", "#b5532f"])
def test_light_section_band_differs_from_surface(main: str) -> None:
    light = derive_palette(main, "#d9a441", None, "balanced")["light"]
    step = to_oklch(light["surface"])[0] - to_oklch(light["section-bg"])[0]
    assert step >= 0.04  # 0.045 asked for; hex rounding costs a little


def test_iris_light_roles_are_unchanged() -> None:
    light = preset_tokens("iris", intensity="balanced", footer="main")["light"]
    assert light["footer-bg"] == "#243329"
