"""Accessible light and dark palettes derived from two brand colours (feature 005, research §3).

The owner picks a **main** and an **accent** colour (or a ready-made preset). This module
derives the 13 colour tokens of ``apps/client/global.css`` for both themes, checks them
against WCAG 2.2 AA with the same rules as ``apps/client/tests/unit/tokens-contrast.test.ts``,
and, when a check fails, proposes the nearest compliant shade of the colour the owner entered.

Colour maths uses OKLab/OKLCH (Björn Ottosson's published matrices); contrast uses the WCAG 2.x
relative-luminance formula. Everything here is pure and deterministic: the same input always
yields byte-identical tokens. The ``iris`` preset is a literal copy of global.css, never
derived, so "Restore Iris default" gives exactly the design palette (feature 010, R11).

Feature 007 (research R10) adds colour roles on top of the 13 tokens: ``ROLE_NAMES``. The
``colorIntensity`` decides how many carry studio colour. At ``subtle`` every role is an alias of
a base token (SC-020, checked in ``tests/test_palette.py``). The aliases equal the defaults in
global.css. Exception (feature 010, R11, FR-022b): the ``iris`` preset carries literal header
and footer roles (``Preset.roles``, green footer) at subtle and balanced when the header is
neutral, the footer is main and the secondary colour is the preset's own, and the full literal
set (sand ``section-bg``, ochre ``secondary``) at balanced only; its badges derive. Every other
combination uses the aliases and derivations below:

====================================  ==========================================
role                                  subtle alias (same value as the token)
====================================  ==========================================
secondary                             accent
on-secondary                          on-primary
primary-soft, accent-soft,            card
secondary-soft, badge-*-bg,
card-highlight
header-bg, footer-bg,                 surface
page-header-bg, section-bg
header-ink, footer-ink, menu-icon     ink
badge-info-ink                        primary
badge-success/warning/danger-ink      success / warning / danger
====================================  ==========================================

``balanced`` gives the soft tints, a sand ``section-bg`` (a neutral a step from the surface),
``page-header-bg`` and ``card-highlight`` (= ``primary-soft``), ``menu-icon`` (= ``primary``),
and the ``badge-*`` pairs real colours. ``vivid`` deepens the tints (``primary-soft``,
``accent-soft``, ``secondary-soft``): ``page-header-bg`` and ``section-bg`` (= ``primary-soft``,
also the fill of selected day and filter chips) and ``card-highlight`` (= ``accent-soft``).
The header and footer
choices (neutral, main, accent, secondary) apply at every intensity (in dark mode a colour
becomes a deep tint of it, OKLCH lightness 0.24, so the bars never outshine the page);
``neutral`` is the ``surface`` / ``ink`` alias. The secondary, when the owner leaves it empty,
is the OKLab midpoint of the main and accent colours.
"""

from __future__ import annotations

import math
import re
from dataclasses import dataclass
from typing import Literal

Theme = Literal["light", "dark"]
Tokens = dict[str, str]
ThemeTokens = dict[str, Tokens]

TOKEN_NAMES: tuple[str, ...] = (
    "surface",
    "card",
    "ink",
    "muted",
    "primary",
    "on-primary",
    "accent",
    "success",
    "warning",
    "danger",
    "divider",
    "input-border",
    "ring",
)
# Feature 007 colour roles (contract order). The 13 tokens above stay the pre-007 set.
ROLE_NAMES: tuple[str, ...] = (
    "secondary",
    "on-secondary",
    "primary-soft",
    "accent-soft",
    "secondary-soft",
    "header-bg",
    "header-ink",
    "footer-bg",
    "footer-ink",
    "page-header-bg",
    "section-bg",
    "card-highlight",
    "menu-icon",
    "badge-info-bg",
    "badge-info-ink",
    "badge-success-bg",
    "badge-success-ink",
    "badge-warning-bg",
    "badge-warning-ink",
    "badge-danger-bg",
    "badge-danger-ink",
)
THEMES: tuple[Theme, Theme] = ("light", "dark")
INTENSITIES = ("subtle", "balanced", "vivid")
CHOICES = ("neutral", "main", "accent", "secondary")
BADGES = ("info", "success", "warning", "danger")

# The Iris identity of feature 010 (research R11), copied from apps/client/global.css
# (test_palette asserts parity).
IRIS_TOKENS: ThemeTokens = {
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

# The literal Iris roles of research R11 (sand and ochre of the design). They apply only for
# intensity subtle or balanced, a neutral header and a main footer; badge-* keep deriving.
IRIS_ROLES: ThemeTokens = {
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

# Contrast rules (FR-005): text 4.5:1 on surface and card; on-primary 4.5:1 on primary;
# boundaries (inputs, primary buttons, focus ring) 3:1 on surface and card.
TEXT_TOKENS = ("ink", "muted", "primary", "accent", "success", "warning", "danger")
BOUNDARY_TOKENS = ("input-border", "primary", "ring")

_HEX = re.compile(r"^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$")


@dataclass(frozen=True)
class Preset:
    """A named, pre-checked pair of colours; ``tokens`` and ``roles`` are literal for Iris."""

    id: str
    name_fr: str
    name_en: str
    main: str
    accent: str
    secondary: str
    tokens: ThemeTokens | None = None
    roles: ThemeTokens | None = None


PRESETS: dict[str, Preset] = {
    preset.id: preset
    for preset in (
        Preset("iris", "Iris", "Iris", "#243329", "#9c5b42", "#d4a373", IRIS_TOKENS, IRIS_ROLES),
        Preset("ocean", "Océan", "Ocean", "#1f5f7a", "#b4532a", "#2e7d6b"),
        Preset("terracotta", "Terre cuite", "Terracotta", "#9a4128", "#2f5d62", "#b07a2a"),
        Preset("lavender", "Lavande", "Lavender", "#5b4b8a", "#a8476d", "#2f6f73"),
        Preset("slate", "Ardoise", "Slate", "#3d4a5c", "#8a5a00", "#6b7f99"),
    )
}


@dataclass(frozen=True)
class ContrastCheck:
    """One WCAG check between two tokens of one theme."""

    id: str
    theme: Theme
    foreground: str
    background: str
    ratio: float
    required: float
    passes: bool

    def as_dict(self) -> dict[str, object]:
        """The ``ContrastCheck`` API shape."""
        return {
            "id": self.id,
            "theme": self.theme,
            "foreground": self.foreground,
            "background": self.background,
            "ratio": self.ratio,
            "required": self.required,
            "passes": self.passes,
        }


# ---------------------------------------------------------------------------------------------
# Hex parsing and WCAG contrast


def parse_hex(value: str) -> str:
    """Normalise ``#rgb`` / ``#rrggbb`` (any case) to lowercase ``#rrggbb``; else ValueError."""
    if not isinstance(value, str):
        raise ValueError("colour must be a string")
    text = value.strip()
    if not _HEX.match(text):
        raise ValueError(f"not a #rgb or #rrggbb colour: {value!r}")
    digits = text[1:].lower()
    if len(digits) == 3:
        digits = "".join(character * 2 for character in digits)
    return f"#{digits}"


def _channels(hex_colour: str) -> tuple[float, float, float]:
    return tuple(int(hex_colour[i : i + 2], 16) / 255 for i in (1, 3, 5))  # type: ignore[return-value]


def relative_luminance(hex_colour: str) -> float:
    """WCAG 2.x relative luminance of an sRGB hex colour."""

    def linear(channel: float) -> float:
        return channel / 12.92 if channel <= 0.03928 else ((channel + 0.055) / 1.055) ** 2.4

    red, green, blue = (linear(c) for c in _channels(hex_colour))
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue


def contrast(first: str, second: str) -> float:
    """WCAG contrast ratio between two hex colours (1 to 21)."""
    high, low = sorted((relative_luminance(first), relative_luminance(second)), reverse=True)
    return (high + 0.05) / (low + 0.05)


def _check_id(theme: str, foreground: str, background: str, required: float) -> str:
    """``light.primary.on_surface`` (text, 4.5:1) or ``light.ring.boundary_on_card`` (3:1)."""
    relation = "on" if required == 4.5 else "boundary_on"
    return f"{theme}.{foreground.replace('-', '_')}.{relation}_{background.replace('-', '_')}"


def _role_pairs(
    intensity: str | None, header: str | None, footer: str | None
) -> list[tuple[str, str, float]]:
    """The 007 pairs for the saved combination only (FR-101); nothing for ``None`` choices."""
    pairs: list[tuple[str, str, float]] = []
    if header is not None:
        pairs.append(("header-ink", "header-bg", 4.5))
    if footer is not None:
        pairs.append(("footer-ink", "footer-bg", 4.5))
    if intensity in ("balanced", "vivid"):
        pairs += [("ink", f"{name}-soft", 4.5) for name in ("primary", "accent", "secondary")]
        pairs += [("ink", "page-header-bg", 4.5), ("ink", "section-bg", 4.5)]
        pairs.append(("ink", "card-highlight", 4.5))
        pairs += [(f"badge-{name}-ink", f"badge-{name}-bg", 4.5) for name in BADGES]
        pairs += [("menu-icon", "surface", 3.0), ("menu-icon", "card", 3.0)]
    return pairs


def check_tokens(
    tokens: ThemeTokens,
    *,
    intensity: str | None = None,
    header: str | None = None,
    footer: str | None = None,
) -> list[ContrastCheck]:
    """Run every contrast rule on both themes (21 checks per theme, 42 in all).

    The 007 role pairs are added for the given intensity and header and footer choices only
    (FR-101): a choice left as ``None`` is not checked. The header and footer ink pairs are
    checked whenever their choice is given.
    """
    checks: list[ContrastCheck] = []
    for theme in THEMES:
        values = tokens[theme]
        pairs: list[tuple[str, str, float]] = [
            (name, background, 4.5) for name in TEXT_TOKENS for background in ("surface", "card")
        ]
        pairs.append(("on-primary", "primary", 4.5))
        pairs += [
            (name, background, 3.0)
            for name in BOUNDARY_TOKENS
            for background in ("surface", "card")
        ]
        pairs += _role_pairs(intensity, header, footer)
        for foreground, background, required in pairs:
            ratio = contrast(values[foreground], values[background])
            checks.append(
                ContrastCheck(
                    id=_check_id(theme, foreground, background, required),
                    theme=theme,
                    foreground=foreground,
                    background=background,
                    ratio=round(ratio, 2),
                    required=required,
                    passes=ratio >= required,
                )
            )
    return checks


# ---------------------------------------------------------------------------------------------
# OKLab / OKLCH


def _to_linear(channel: float) -> float:
    return channel / 12.92 if channel <= 0.04045 else ((channel + 0.055) / 1.055) ** 2.4


def _from_linear(channel: float) -> float:
    return 12.92 * channel if channel <= 0.0031308 else 1.055 * channel ** (1 / 2.4) - 0.055


def to_oklch(hex_colour: str) -> tuple[float, float, float]:
    """Return ``(L, C, H)`` with L in 0–1, C ≥ 0, and H in degrees (0 for greys)."""
    red, green, blue = (_to_linear(c) for c in _channels(hex_colour))
    long = 0.4122214708 * red + 0.5363325363 * green + 0.0514459929 * blue
    medium = 0.2119034982 * red + 0.6806995451 * green + 0.1073969566 * blue
    short = 0.0883024619 * red + 0.2817188376 * green + 0.6299787005 * blue
    long_, medium_, short_ = (math.copysign(abs(v) ** (1 / 3), v) for v in (long, medium, short))
    lightness = 0.2104542553 * long_ + 0.7936177850 * medium_ - 0.0040720468 * short_
    a = 1.9779984951 * long_ - 2.4285922050 * medium_ + 0.4505937099 * short_
    b = 0.0259040371 * long_ + 0.7827717662 * medium_ - 0.8086757660 * short_
    chroma = math.hypot(a, b)
    hue = math.degrees(math.atan2(b, a)) % 360 if chroma > 1e-4 else 0.0
    return lightness, chroma, hue


def _oklch_to_linear(lightness: float, chroma: float, hue: float) -> tuple[float, float, float]:
    a = chroma * math.cos(math.radians(hue))
    b = chroma * math.sin(math.radians(hue))
    long_ = lightness + 0.3963377774 * a + 0.2158037573 * b
    medium_ = lightness - 0.1055613458 * a - 0.0638541728 * b
    short_ = lightness - 0.0894841775 * a - 1.2914855480 * b
    long, medium, short = long_**3, medium_**3, short_**3
    return (
        4.0767416621 * long - 3.3077115913 * medium + 0.2309699292 * short,
        -1.2684380046 * long + 2.6097574011 * medium - 0.3413193965 * short,
        -0.0041960863 * long - 0.7034186147 * medium + 1.7076147010 * short,
    )


def _in_gamut(rgb: tuple[float, float, float]) -> bool:
    return all(-1e-6 <= channel <= 1 + 1e-6 for channel in rgb)


def from_oklch(lightness: float, chroma: float, hue: float) -> str:
    """Hex colour for an OKLCH value; chroma is reduced until the colour fits in sRGB."""
    lightness = min(max(lightness, 0.0), 1.0)
    rgb = _oklch_to_linear(lightness, chroma, hue)
    if not _in_gamut(rgb):
        low, high = 0.0, chroma
        for _ in range(30):
            middle = (low + high) / 2
            if _in_gamut(_oklch_to_linear(lightness, middle, hue)):
                low = middle
            else:
                high = middle
        rgb = _oklch_to_linear(lightness, low, hue)
    channels = (round(min(max(_from_linear(min(max(c, 0.0), 1.0)), 0.0), 1.0) * 255) for c in rgb)
    return "#" + "".join(f"{channel:02x}" for channel in channels)


# ---------------------------------------------------------------------------------------------
# Derivation


_STATUS_HUES = {"success": 145.0, "warning": 75.0, "danger": 27.0}
_STATUS_CHROMA = 0.13


def _solve_lightness(hue: float, backgrounds: tuple[str, ...], *, darker: bool) -> str:
    """The status colour nearest the backgrounds' lightness reaching 4.5:1 on all of them.

    ``darker`` (light theme) looks for the lightest passing shade, otherwise (dark theme) the
    darkest. Contrast is monotonic in OKLCH lightness at a fixed hue, so bisection finds it.
    """

    def passes(lightness: float) -> bool:
        candidate = from_oklch(lightness, _STATUS_CHROMA, hue)
        return all(contrast(candidate, background) >= 4.5 for background in backgrounds)

    low, high = 0.0, 1.0
    for _ in range(40):
        middle = (low + high) / 2
        if passes(middle) == darker:
            low = middle
        else:
            high = middle
    return from_oklch(low if darker else high, _STATUS_CHROMA, hue)


def _lightened(hex_colour: str, minimum: float) -> str:
    lightness, chroma, hue = to_oklch(hex_colour)
    if lightness >= minimum:
        return hex_colour
    return from_oklch(minimum, chroma, hue)


def _neutrals(hue: float) -> ThemeTokens:
    """Surfaces, text, dividers, and input borders tinted with the main colour's hue."""
    light = {
        "surface": from_oklch(0.975, 0.008, hue),
        "card": "#ffffff",
        "ink": from_oklch(0.26, 0.020, hue),
        "muted": from_oklch(0.47, 0.015, hue),
        "divider": from_oklch(0.89, 0.012, hue),
        "input-border": from_oklch(0.60, 0.015, hue),
    }
    dark = {
        "surface": from_oklch(0.18, 0.010, hue),
        "card": from_oklch(0.22, 0.012, hue),
        "ink": from_oklch(0.93, 0.010, hue),
        "muted": from_oklch(0.78, 0.012, hue),
        "divider": from_oklch(0.30, 0.010, hue),
        "input-border": from_oklch(0.60, 0.012, hue),
    }
    for name, status_hue in _STATUS_HUES.items():
        light[name] = _solve_lightness(status_hue, (light["surface"], light["card"]), darker=True)
        dark[name] = _solve_lightness(status_hue, (dark["surface"], dark["card"]), darker=False)
    return {"light": light, "dark": dark}


def _with_colours(neutrals: ThemeTokens, main: str, accent: str, hue: float) -> ThemeTokens:
    """Add primary, on-primary, ring, and accent (the tokens the owner's colours drive)."""
    light, dark = dict(neutrals["light"]), dict(neutrals["dark"])
    light["primary"] = main
    light["on-primary"] = (
        "#ffffff" if contrast("#ffffff", main) >= 4.5 else from_oklch(0.22, 0.02, hue)
    )
    light["accent"] = accent
    dark["primary"] = _lightened(main, 0.74)
    dark["on-primary"] = (
        dark["surface"] if contrast(dark["surface"], dark["primary"]) >= 4.5 else "#ffffff"
    )
    dark["accent"] = _lightened(accent, 0.76)
    light["ring"], dark["ring"] = light["primary"], dark["primary"]
    return {
        "light": {name: light[name] for name in TOKEN_NAMES},
        "dark": {name: dark[name] for name in TOKEN_NAMES},
    }


def derive_secondary(main: str, accent: str) -> str:
    """The secondary colour when the owner leaves it empty: the OKLab midpoint of both."""
    values = []
    for colour in (parse_hex(main), parse_hex(accent)):
        lightness, chroma, hue = to_oklch(colour)
        values.append(
            (lightness, chroma * math.cos(math.radians(hue)), chroma * math.sin(math.radians(hue)))
        )
    (l1, a1, b1), (l2, a2, b2) = values
    a_mid, b_mid = (a1 + a2) / 2, (b1 + b2) / 2
    chroma = math.hypot(a_mid, b_mid)
    hue = math.degrees(math.atan2(b_mid, a_mid)) % 360 if chroma > 1e-4 else 0.0
    return from_oklch((l1 + l2) / 2, chroma, hue)


# Smallest OKLCH lightness step between the light surface and the section band (balanced).
_BAND_STEP = 0.045
# Lightness of a dark header or footer fill: a step above the dark surface (0.18), well
# below the primary.
_DARK_BAR_LIGHTNESS = 0.24


def _tint(colour: str, theme: Theme) -> str:
    """A pale (light) or deep (dark) tint of a colour, for soft backgrounds and badges."""
    _, chroma, hue = to_oklch(colour)
    return from_oklch(0.965 if theme == "light" else 0.27, min(chroma, 0.03), hue)


def _deep_tint(colour: str, theme: Theme) -> str:
    """A stronger tint than ``_tint`` (vivid): visibly coloured, still readable under the ink."""
    _, chroma, hue = to_oklch(colour)
    return from_oklch(0.92 if theme == "light" else 0.33, min(chroma, 0.05), hue)


def _sand(surface: str, theme: Theme) -> str:
    """The neutral band colour of balanced: a step away from the surface, same faint hue."""
    lightness, _, hue = to_oklch(surface)
    if theme == "light":
        # At least _BAND_STEP below the surface, so the band reads as a different tone.
        return from_oklch(min(0.945, lightness - _BAND_STEP), 0.012, hue)
    return from_oklch(0.25, 0.012, hue)


def _dark_bar_fill(colour: str) -> str:
    """The dark header or footer: a deep tint of the chosen colour, never the brightest surface."""
    _, chroma, hue = to_oklch(colour)
    return from_oklch(_DARK_BAR_LIGHTNESS, min(chroma, 0.07), hue)


def _readable(foreground: str, background: str, theme: Theme) -> str:
    """The foreground, moved in lightness (darker in light, lighter in dark) to reach 4.5:1."""
    lightness, chroma, hue = to_oklch(foreground)
    for _ in range(100):
        if contrast(foreground, background) >= 4.5:
            break
        lightness += -0.01 if theme == "light" else 0.01
        foreground = from_oklch(lightness, chroma, hue)
    return foreground


def _ink_for(background: str, base: Tokens) -> str:
    """The first of the theme's own inks and white or black that reaches 4.5:1 on a fill."""
    for candidate in (base["on-primary"], base["card"], base["ink"], "#ffffff", "#000000"):
        if contrast(candidate, background) >= 4.5:
            return candidate
    return "#000000"


def add_roles(
    tokens: ThemeTokens,
    main: str,
    accent: str,
    secondary: str | None = None,
    intensity: str = "balanced",
    header: str = "neutral",
    footer: str = "neutral",
) -> ThemeTokens:
    """The 13 tokens plus the 007 colour roles for an intensity and header/footer choices.

    The module docstring lists what each intensity resolves; ``subtle`` aliases pre-007 tokens.
    """
    secondary = parse_hex(secondary) if secondary else derive_secondary(main, accent)
    result: ThemeTokens = {}
    for theme in THEMES:
        base = {name: tokens[theme][name] for name in TOKEN_NAMES}
        real_secondary = secondary if theme == "light" else _lightened(secondary, 0.76)
        fills = {"main": base["primary"], "accent": base["accent"], "secondary": real_secondary}
        roles = {
            "secondary": base["accent"],
            "on-secondary": base["on-primary"],
            "primary-soft": base["card"],
            "accent-soft": base["card"],
            "secondary-soft": base["card"],
            "page-header-bg": base["surface"],
            "section-bg": base["surface"],
            "card-highlight": base["card"],
            "menu-icon": base["ink"],
            "badge-info-ink": base["primary"],
            "badge-success-ink": base["success"],
            "badge-warning-ink": base["warning"],
            "badge-danger-ink": base["danger"],
        }
        for badge in BADGES:
            roles[f"badge-{badge}-bg"] = base["card"]
        if intensity in ("balanced", "vivid"):
            roles.update(
                {
                    "secondary": real_secondary,
                    "on-secondary": _ink_for(real_secondary, base),
                    "primary-soft": _tint(base["primary"], theme),
                    "accent-soft": _tint(base["accent"], theme),
                    "secondary-soft": _tint(real_secondary, theme),
                    "menu-icon": base["primary"],
                }
            )
            roles["page-header-bg"] = roles["primary-soft"]
            roles["card-highlight"] = roles["primary-soft"]
            roles["section-bg"] = _sand(base["surface"], theme)
            sources = {"info": "primary", "success": "success", "warning": "warning"}
            sources["danger"] = "danger"
            for badge, source in sources.items():
                roles[f"badge-{badge}-bg"] = (
                    roles["primary-soft"] if badge == "info" else _tint(base[source], theme)
                )
                roles[f"badge-{badge}-ink"] = _readable(
                    base[source], roles[f"badge-{badge}-bg"], theme
                )
        if intensity == "vivid":
            # Stronger tints; the deep main tint also fills the selected day and filter chips.
            roles["primary-soft"] = _deep_tint(base["primary"], theme)
            roles["accent-soft"] = _deep_tint(base["accent"], theme)
            roles["secondary-soft"] = _deep_tint(real_secondary, theme)
            roles["page-header-bg"] = roles["section-bg"] = roles["primary-soft"]
            roles["card-highlight"] = roles["accent-soft"]
            roles["badge-info-bg"] = roles["primary-soft"]
            roles["badge-info-ink"] = _readable(base["primary"], roles["badge-info-bg"], theme)
        for part, choice in (("header", header), ("footer", footer)):
            if choice == "neutral":
                roles[f"{part}-bg"], roles[f"{part}-ink"] = base["surface"], base["ink"]
            elif theme == "dark":
                fill = _dark_bar_fill(fills[choice])
                roles[f"{part}-bg"] = fill
                roles[f"{part}-ink"] = _readable(base["ink"], fill, theme)
            else:
                roles[f"{part}-bg"] = fills[choice]
                roles[f"{part}-ink"] = _ink_for(fills[choice], base)
        result[theme] = {**base, **{name: roles[name] for name in ROLE_NAMES}}
    return result


def derive_palette(
    main: str,
    accent: str,
    secondary: str | None = None,
    intensity: str = "balanced",
    header: str = "neutral",
    footer: str = "neutral",
) -> ThemeTokens:
    """Derive both themes' tokens and colour roles (research §3 table and R10)."""
    main, accent = parse_hex(main), parse_hex(accent)
    hue = to_oklch(main)[2]
    base = _with_colours(_neutrals(hue), main, accent, hue)
    return add_roles(base, main, accent, secondary, intensity, header, footer)


# Which tokens each entered colour drives; a suggestion must make these checks pass. The 007
# roles join the set when the header or footer uses that colour.
_DRIVEN_BY = {
    "main": ("primary", "on-primary", "ring", "primary-soft", "menu-icon", "badge-info-ink"),
    "accent": ("accent", "accent-soft"),
    "secondary": ("secondary", "on-secondary", "secondary-soft"),
}


def _driven_checks_pass(tokens: ThemeTokens, colour: str, options: dict[str, str | None]) -> bool:
    driven = set(_DRIVEN_BY[colour])
    for part in ("header", "footer"):
        if options[part] == colour:
            driven |= {f"{part}-bg", f"{part}-ink"}
    return all(
        check.passes
        for check in check_tokens(
            tokens,
            intensity=options["intensity"],
            header=options["header"],
            footer=options["footer"],
        )
        if check.foreground in driven or check.background in driven
    )


def suggest(
    main: str,
    accent: str,
    secondary: str | None = None,
    intensity: str | None = None,
    header: str | None = None,
    footer: str | None = None,
) -> dict[str, str]:
    """Nearest compliant shade (same hue, lightness in 0.005 steps) per failing entered colour.

    A colour gets a suggestion only when a check it drives fails. The search moves away from
    the entered lightness in both directions, closest first, and stops at the first shade
    where every check that colour drives passes. The neutrals depend on the hue only, which a
    lightness change keeps, so they are derived once. The secondary is considered only when the
    owner entered one. ``None`` options leave the 007 pairs unchecked (FR-101).
    """
    main, accent = parse_hex(main), parse_hex(accent)
    hue = to_oklch(main)[2]
    neutrals = _neutrals(hue)
    entered = {"main": main, "accent": accent}
    if secondary:
        entered["secondary"] = parse_hex(secondary)
    options = {"intensity": intensity, "header": header, "footer": footer}

    def build(values: dict[str, str]) -> ThemeTokens:
        base = _with_colours(neutrals, values["main"], values["accent"], hue)
        return add_roles(
            base,
            values["main"],
            values["accent"],
            values.get("secondary"),
            intensity or "subtle",
            header or "neutral",
            footer or "neutral",
        )

    tokens = build(entered)
    suggestions: dict[str, str] = {}
    for colour, value in entered.items():
        if _driven_checks_pass(tokens, colour, options):
            continue
        lightness, chroma, colour_hue = to_oklch(value)
        for step in range(1, 201):
            found = None
            for direction in (-1, 1):
                candidate_l = lightness + direction * step * 0.005
                if not 0.0 <= candidate_l <= 1.0:
                    continue
                candidate = from_oklch(candidate_l, chroma, colour_hue)
                if _driven_checks_pass(
                    build(dict(entered, **{colour: candidate})), colour, options
                ):
                    found = candidate
                    break
            if found:
                suggestions[colour] = found
                break
    return suggestions


def preset_tokens(
    preset_id: str,
    secondary: str | None = None,
    intensity: str = "balanced",
    header: str = "neutral",
    footer: str = "neutral",
) -> ThemeTokens:
    """Tokens of a ready-made palette (literal 13 for ``iris``); KeyError for an unknown id.

    ``secondary`` overrides the preset's own secondary colour.
    """
    preset = PRESETS[preset_id]
    secondary = secondary or preset.secondary
    if preset.tokens is not None:
        base = {theme: dict(values) for theme, values in preset.tokens.items()}
        if (
            preset.roles is not None
            and intensity in ("subtle", "balanced")
            and (header, footer) == ("neutral", "main")
            and secondary.lower() == preset.secondary.lower()
        ):
            derived = add_roles(
                base, preset.main, preset.accent, secondary, intensity, header, footer
            )
            if intensity == "subtle":
                # FR-022b: subtle keeps the aliases; only the header and footer choice is literal.
                keep = ("header-bg", "header-ink", "footer-bg", "footer-ink")
                return {
                    theme: {**derived[theme], **{k: preset.roles[theme][k] for k in keep}}
                    for theme in THEMES
                }
            # Feature 010 (R11): literal roles; the badges keep the balanced derivation.
            return {theme: {**derived[theme], **preset.roles[theme]} for theme in THEMES}
        return add_roles(base, preset.main, preset.accent, secondary, intensity, header, footer)
    return derive_palette(preset.main, preset.accent, secondary, intensity, header, footer)


def palette_result(
    kind: str,
    *,
    preset_id: str | None = None,
    main: str = "",
    accent: str = "",
    secondary: str | None = None,
    intensity: str | None = None,
    header: str | None = None,
    footer: str | None = None,
) -> dict[str, object]:
    """The ``PaletteResult`` API shape for a preset or a custom pair of colours.

    Without ``intensity``, ``header``, and ``footer`` only the 42 pre-007 checks run and the
    role tokens read ``subtle``; with them the preview covers the combination being edited.
    """
    shape = (intensity or "subtle", header or "neutral", footer or "neutral")
    if kind == "preset":
        preset = PRESETS[preset_id or ""]
        tokens = preset_tokens(preset.id, secondary, *shape)
        main, accent = preset.main, preset.accent
        palette: dict[str, object] = {"kind": "preset", "presetId": preset.id}
        suggestions: dict[str, str] = {}
    else:
        main, accent = parse_hex(main), parse_hex(accent)
        tokens = derive_palette(main, accent, secondary, *shape)
        palette = {"kind": "custom", "main": main, "accent": accent}
        suggestions = {}
    checks = check_tokens(tokens, intensity=intensity, header=header, footer=footer)
    passes = all(check.passes for check in checks)
    if kind == "custom" and not passes:
        suggestions = suggest(main, accent, secondary, intensity, header, footer)
    return {
        "palette": palette,
        "main": main,
        "accent": accent,
        "tokens": tokens,
        "checks": [check.as_dict() for check in checks],
        "passes": passes,
        "suggestions": suggestions,
    }
