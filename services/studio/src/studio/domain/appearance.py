"""The studio's website appearance: shared draft, publish, restore, and reads (feature 005).

- One **draft** row shared by every owner. Each write sends ``If-Match`` with the draft
  version, and every write (publish included) bumps it, so an owner whose screen predates
  someone else's save or publish is refused with ``412 appearance.version_conflict``
  (FR-018).
- **Publishing** is audit-first: Identity's security log records ``appearance.published``
  before anything changes, and an unavailable log refuses the publish (FR-002). Then the
  published row becomes ``previous`` and a copy of the draft becomes ``published``.
- **Menu** entries refer to information pages by ID and are reconciled with the currently
  published pages on every read (:func:`resolve_menu`), so publishing or archiving a page needs
  no appearance write (FR-014).
- Colour tokens are derived by :mod:`studio.domain.palette` when the draft is saved and stored,
  so a later change to the derivation never alters a live site (research §5).
- **Palette roles** (features 007 and 010): next to the 13 tokens,
  ``studio.domain.palette.ROLE_NAMES`` (``secondary``, ``section-bg``, ``header-bg``,
  ``footer-bg``, badge pairs, ...) are derived from the main, accent and optional secondary
  colour and the colour intensity; see that module.
- **Pricing** (feature 010): ``pricing`` is a menu route key (``FIXED_MENU_KEYS``, hideable, not
  locked) and a home section key (``HOME_SECTION_KEYS``, after ``teachers``). Home sections
  stored before feature 010 get it inserted by :func:`normalise_home_sections`.
- **Footer default**: ``footer_color`` defaults to ``main`` (the green footer of the ``iris``
  preset); migration 0017 moved stored ``iris`` preset rows from ``neutral`` to ``main``.
"""

from __future__ import annotations

import re
from collections.abc import Iterable
from datetime import UTC, date, datetime
from typing import Any, Protocol
from uuid import UUID

from iris_security.authorization import Principal
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import delete, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from studio.api.errors import PlanningProblem
from studio.domain import palette
from studio.domain.brand_images import ImageRejected, icon_variants, logo_variant
from studio.domain.media import replace_media_references
from studio.domain.presentation import localized
from studio.domain.rich_text import RichTextError, media_ids, sanitize_footer_text
from studio.identity_directory import AuditUnavailable
from studio.models import BrandAsset, ContentPage, Studio, StudioAppearance
from studio.models.media import MediaAsset, MediaReference

# `pricing` came with feature 010; it is not locked, so the owner can hide it.
FIXED_MENU_KEYS: tuple[str, ...] = ("home", "schedule", "teachers", "news", "pricing")
LOCKED_MENU_KEYS = frozenset({"home", "schedule"})
MENU_MAX_ENTRIES = 60
HOME_SECTION_KEYS: tuple[str, ...] = (
    "next_class",
    "upcoming_classes",
    "teachers",
    "news",
    "practical_info",
    "pricing",
)
DEFAULT_MENU: list[dict[str, Any]] = [
    {"kind": "route", "id": key, "visible": True} for key in FIXED_MENU_KEYS
]
# Limits of feature 007 (spec FR-089).
MENU_LABEL_MAX = 24
MENU_EXTERNAL_MAX = 6
FOOTER_TITLE_MAX = 40
FOOTER_LABEL_MAX = 40
ANNOUNCEMENT_TEXT_MAX = 140
# Footer keys a client might send to remove or rename the links it draws itself (FR-088).
LOCKED_FOOTER_KEYS = frozenset({"lockedLinks", "terms", "privacy", "sourceCode", "source", "about"})
URL_MAX = 500
FOOTER_COLUMNS_MAX = 3
FOOTER_LINKS_MAX = 8
FOOTER_SOCIAL_MAX = 8
SOCIAL_NETWORKS = frozenset({"instagram", "facebook", "youtube", "tiktok", "linkedin", "whatsapp"})
_EXTERNAL_SCHEMES = ("https://", "mailto:", "tel:")
DEFAULT_HOME_SECTIONS: list[dict[str, Any]] = [
    {"key": key, "visible": True} for key in HOME_SECTION_KEYS
]

# Every field that makes up one appearance; copied between states as a whole.
APPEARANCE_FIELDS = (
    "palette_kind",
    "preset_id",
    "main_color",
    "accent_color",
    "tokens",
    "contrast_passes",
    "menu",
    "home_sections",
    "announcement",
    "footer",
    "secondary_color",
    "color_intensity",
    "header_color",
    "footer_color",
    "logo_asset_id",
    "icon_asset_id",
)
# Colour settings (feature 007, US14): request name -> stored field, and their defaults.
COLOUR_FIELDS = {
    "secondaryColor": "secondary_color",
    "colorIntensity": "color_intensity",
    "headerColor": "header_color",
    "footerColor": "footer_color",
}
DEFAULT_COLOUR_SETTINGS: dict[str, Any] = {
    "secondary_color": None,
    "color_intensity": "balanced",
    "header_color": "neutral",
    "footer_color": "main",
}


class AuditWriter(Protocol):
    """Identity's security-log writer (``studio.identity_directory.IdentityAudit``)."""

    async def record_audit(
        self, event_type: str, *, actor_id: UUID, request_id: str, metadata: dict[str, str | int]
    ) -> None: ...


class AppearanceDraftInput(BaseModel):
    """``AppearanceDraftInput``: shapes are checked here, rules (and codes) in the domain."""

    model_config = ConfigDict(extra="forbid")

    palette: dict[str, Any]
    menu: list[Any] = Field(max_length=200)
    homeSections: list[Any] = Field(max_length=20)  # noqa: N815
    # Left out = keep the draft's value; null = clear it (feature 007).
    announcement: dict[str, Any] | None = None
    footer: dict[str, Any] | None = None
    # Colour settings (feature 007): left out = keep the draft's value. Values are checked by
    # ``parse_colour_settings`` so that every refusal is a 422 on the field path.
    secondaryColor: Any = None  # noqa: N815
    colorIntensity: Any = None  # noqa: N815
    headerColor: Any = None  # noqa: N815
    footerColor: Any = None  # noqa: N815


def _problem(status: int, code: str, field: str | None, detail: str, **kwargs) -> PlanningProblem:
    return PlanningProblem(status, code, field, detail, **kwargs)


# ---------------------------------------------------------------------------------------------
# Palette, menu, and home-section rules


def parse_colour_settings(
    raw: dict[str, Any], current: dict[str, Any] | None = None
) -> dict[str, Any]:
    """Validate the 007 colour settings in ``raw`` and merge them over ``current``.

    ``raw`` uses the request names (``secondaryColor``, ...); keys that are absent keep their
    value in ``current`` (default: the defaults for a new studio). Refusals are plain 422s on
    the field path. Returns the stored field names.
    """
    settings = dict(DEFAULT_COLOUR_SETTINGS if current is None else current)
    for name, field in COLOUR_FIELDS.items():
        if name not in raw:
            continue
        value = raw[name]
        if name == "secondaryColor":
            if value is not None:
                try:
                    value = palette.parse_hex(value)
                except ValueError:
                    raise _problem(
                        422, None, name, "secondaryColor is not a #rrggbb colour code"
                    ) from None
                if len(raw[name]) != 7:
                    raise _problem(422, None, name, "secondaryColor must be #rrggbb")
        else:
            allowed = palette.INTENSITIES if name == "colorIntensity" else palette.CHOICES
            if value not in allowed:
                raise _problem(422, None, name, f"{name} must be one of {', '.join(allowed)}")
        settings[field] = value
    return settings


def parse_palette(
    raw: dict[str, Any], colours: dict[str, Any] | None = None, *, explicit_secondary: bool = True
) -> dict[str, Any]:
    """Validate a ``PaletteInput`` and return the stored palette fields with derived tokens.

    ``colours`` are the resolved colour settings (stored names, see ``parse_colour_settings``).
    A preset sets the secondary colour (FR-100) unless ``explicit_secondary`` carries an owner
    choice; the contrast flag covers the saved combination only (FR-101).
    """
    settings = dict(DEFAULT_COLOUR_SETTINGS if colours is None else colours)
    options = {
        "intensity": settings["color_intensity"],
        "header": settings["header_color"],
        "footer": settings["footer_color"],
    }
    kind = raw.get("kind")
    if kind == "preset":
        preset_id = raw.get("presetId")
        if set(raw) - {"kind", "presetId"} or preset_id not in palette.PRESETS:
            raise _problem(422, "appearance.preset_unknown", "presetId", "Unknown palette")
        preset = palette.PRESETS[preset_id]
        if not (explicit_secondary and settings["secondary_color"]):
            settings["secondary_color"] = preset.secondary
        tokens = palette.preset_tokens(preset_id, settings["secondary_color"], **options)
        values = {
            "palette_kind": "preset",
            "preset_id": preset_id,
            "main_color": preset.main,
            "accent_color": preset.accent,
        }
    elif kind == "custom":
        if set(raw) - {"kind", "main", "accent"}:
            raise _problem(422, "appearance.color_invalid", None, "Unexpected palette field")
        main_accent = {}
        for field in ("main", "accent"):
            try:
                main_accent[field] = palette.parse_hex(raw.get(field))  # type: ignore[arg-type]
            except ValueError:
                raise _problem(
                    422, "appearance.color_invalid", field, f"{field} is not a colour code"
                ) from None
        tokens = palette.derive_palette(
            main_accent["main"], main_accent["accent"], settings["secondary_color"], **options
        )
        values = {
            "palette_kind": "custom",
            "preset_id": None,
            "main_color": main_accent["main"],
            "accent_color": main_accent["accent"],
        }
    else:
        raise _problem(422, "appearance.preset_unknown", "presetId", "Unknown palette kind")
    values.update(settings)
    values["tokens"] = tokens
    values["contrast_passes"] = all(
        check.passes for check in palette.check_tokens(tokens, **options)
    )
    return values


def contrast_checks(values: dict[str, Any]) -> list[palette.ContrastCheck]:
    """The contrast checks of the combination a row holds (FR-101: only what is chosen)."""
    return palette.check_tokens(
        values["tokens"],
        intensity=values["color_intensity"],
        header=values["header_color"],
        footer=values["footer_color"],
    )


def palette_input(row: StudioAppearance) -> dict[str, Any]:
    """The ``PaletteInput`` that produced a stored row."""
    if row.palette_kind == "preset":
        return {"kind": "preset", "presetId": row.preset_id}
    return {"kind": "custom", "main": row.main_color, "accent": row.accent_color}


def _uuid(value: Any) -> UUID | None:
    if not isinstance(value, str):
        return None
    try:
        return UUID(value)
    except ValueError:
        return None


def _localized_text(
    raw: Any, path: str, limit: int, *, required: bool, code: str = "label_too_long"
) -> dict[str, str | None] | None:
    """A ``{fr, en?}`` text with at most ``limit`` characters per language (FR-089).

    Returns ``{"fr", "en"}`` (an empty English becomes None) or None when ``raw`` is None and
    the text is optional. Shape errors are plain 422s on ``path``.
    """
    if raw is None and not required:
        return None
    if not isinstance(raw, dict) or set(raw) - {"fr", "en"} or not isinstance(raw.get("fr"), str):
        raise _problem(422, None, path, "Expected a text with a French value")
    english = raw.get("en")
    if english is not None and not isinstance(english, str):
        raise _problem(422, None, f"{path}.en", "Expected text")
    if required and not raw["fr"].strip():
        raise _problem(422, None, f"{path}.fr", "The French text is required")
    for language, value in (("fr", raw["fr"]), ("en", english)):
        if value is not None and len(value) > limit:
            raise _problem(
                422, code, f"{path}.{language}", f"At most {limit} characters per language"
            )
    return {"fr": raw["fr"], "en": english or None}


def _check_url(value: Any, path: str, *, allow_site_path: bool = False, schemes=_EXTERNAL_SCHEMES):
    """A web address of at most 500 characters with an allowed scheme (FR-088, FR-089)."""
    if not isinstance(value, str):
        raise _problem(422, None, path, "Expected a web address")
    if len(value) > URL_MAX:
        raise _problem(422, None, path, f"A web address has at most {URL_MAX} characters")
    site_path = allow_site_path and value.startswith("/") and not value.startswith("//")
    if not site_path and not value.lower().startswith(schemes):
        raise _problem(
            422, "link_scheme_not_allowed", path, "This kind of web address is not allowed"
        )
    return value


def validate_menu(entries: list[Any], published_page_ids: set[UUID]) -> list[dict[str, Any]]:
    """Check a submitted menu (007 shape) and return it normalised (FR-010, FR-011, FR-083).

    An entry is ``{kind: route|page|external, id, visible, url?, label?}``. Routes are the four
    fixed destinations, pages are named by uuid, and external entries (at most 6) carry a
    client-chosen uuid, a ``url`` (https:, mailto:, tel:) and a label. Entries are unique per
    (kind, id); Home and Schedule must be present and visible (``locked_entry``); labels have at
    most 24 characters per language. Pages that are no longer published are dropped rather than
    refused: the owner's editor may predate an archive, and reads would drop them anyway.
    """
    if len(entries) > MENU_MAX_ENTRIES:
        raise _problem(422, "appearance.menu_invalid", "menu", "The menu has too many entries")
    seen: set[tuple[str, str]] = set()
    normalised: list[dict[str, Any]] = []
    externals = 0
    for index, entry in enumerate(entries):
        path = f"menu[{index}]"
        if (
            not isinstance(entry, dict)
            or set(entry) - {"kind", "id", "visible", "url", "label"}
            or not {"kind", "id", "visible"} <= set(entry)
            or not isinstance(entry["visible"], bool)
            or not isinstance(entry["id"], str)
        ):
            raise _problem(422, "appearance.menu_invalid", path, "Invalid menu entry")
        kind, entry_id = entry["kind"], entry["id"]
        item: dict[str, Any] = {"kind": kind, "visible": entry["visible"]}
        if kind == "route" and entry_id in FIXED_MENU_KEYS:
            item["id"] = entry_id
        elif kind in ("page", "external") and (parsed := _uuid(entry_id)) is not None:
            item["id"] = str(parsed)
        else:
            raise _problem(422, "appearance.menu_invalid", path, f"Unknown menu entry {kind!r}")
        if (kind, item["id"]) in seen:
            raise _problem(422, "appearance.menu_invalid", path, "Duplicate menu entry")
        seen.add((kind, item["id"]))
        label = _localized_text(entry.get("label"), f"{path}.label", MENU_LABEL_MAX, required=False)
        if kind == "external":
            externals += 1
            if externals > MENU_EXTERNAL_MAX:
                raise _problem(422, "too_many_items", "menu", "At most 6 external links")
            if label is None or not label["fr"].strip():
                raise _problem(422, "appearance.menu_invalid", path, "A link needs a label")
            item["url"] = _check_url(entry.get("url"), f"{path}.url")
        elif entry.get("url") is not None:
            raise _problem(422, "appearance.menu_invalid", path, "Only links carry an address")
        if label is not None:
            item["label"] = label
        if kind == "route" and entry_id in LOCKED_MENU_KEYS and not entry["visible"]:
            raise _problem(422, "locked_entry", f"{path}.visible", f"{entry_id} must stay visible")
        if kind == "page" and UUID(item["id"]) not in published_page_ids:
            continue
        normalised.append(item)
    for key in sorted(LOCKED_MENU_KEYS):
        if ("route", key) not in seen:
            raise _problem(422, "locked_entry", "menu", f"{key} cannot be removed from the menu")
    return normalised


def _iso_date(value: Any, path: str) -> date | None:
    if value is None:
        return None
    try:
        if isinstance(value, str) and re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
            return date.fromisoformat(value)
    except ValueError:
        pass
    raise _problem(422, None, path, "Expected a date (YYYY-MM-DD)")


def validate_announcement(raw: dict[str, Any] | None) -> dict[str, Any] | None:
    """Check the announcement bar and return it normalised; None removes it (FR-084, FR-085).

    ``text`` has at most 140 characters per language; ``url`` is an https address or a site
    path; ``endsOn`` may not precede ``startsOn``.
    """
    if raw is None:
        return None
    if not isinstance(raw, dict) or set(raw) - {"text", "url", "startsOn", "endsOn"}:
        raise _problem(422, None, "announcement", "Unexpected announcement field")
    text = _localized_text(
        raw.get("text"), "announcement.text", ANNOUNCEMENT_TEXT_MAX, required=True
    )
    url = raw.get("url")
    if url is not None:
        url = _check_url(url, "announcement.url", allow_site_path=True, schemes=("https://",))
    starts = _iso_date(raw.get("startsOn"), "announcement.startsOn")
    ends = _iso_date(raw.get("endsOn"), "announcement.endsOn")
    if starts and ends and ends < starts:
        raise _problem(
            422, "announcement_dates_invalid", "announcement.endsOn", "End before the start"
        )
    return {
        "text": text,
        "url": url,
        "startsOn": starts.isoformat() if starts else None,
        "endsOn": ends.isoformat() if ends else None,
    }


def _footer_text(raw: Any) -> dict[str, str | None] | None:
    """Sanitised footer text per language (FR-086); limits apply to the HTML as sent."""
    if raw is None:
        return None
    if not isinstance(raw, dict) or set(raw) - {"fr", "en"}:
        raise _problem(422, None, "footer.text", "Expected a text per language")
    cleaned: dict[str, str | None] = {"fr": None, "en": None}
    for language in ("fr", "en"):
        value = raw.get(language)
        if value is None or value == "":
            continue
        path = f"footer.text.{language}"
        if not isinstance(value, str):
            raise _problem(422, None, path, "Expected text")
        try:
            cleaned[language] = sanitize_footer_text(value, field=path)
        except RichTextError as error:
            code = (
                error.code
                if error.code in ("link_scheme_not_allowed", "rich_text.map_not_allowed")
                else None
            )
            raise _problem(422, code, error.field, "This text cannot be saved") from None
    return cleaned


def _footer_link(raw: Any, path: str, published_page_ids: set[UUID]) -> dict[str, Any] | None:
    """One footer link; None for a page that is no longer published (dropped, as in menus)."""
    kind = raw.get("kind") if isinstance(raw, dict) else None
    if kind == "page" and set(raw) == {"kind", "pageId"} and (page_id := _uuid(raw["pageId"])):
        return {"kind": "page", "pageId": str(page_id)} if page_id in published_page_ids else None
    if kind == "route" and set(raw) == {"kind", "route"} and raw["route"] in FIXED_MENU_KEYS:
        return {"kind": "route", "route": raw["route"]}
    if kind == "external" and set(raw) == {"kind", "url", "label"}:
        label = _localized_text(raw["label"], f"{path}.label", FOOTER_LABEL_MAX, required=True)
        return {"kind": "external", "url": _check_url(raw["url"], f"{path}.url"), "label": label}
    raise _problem(422, None, path, "Invalid footer link")


def validate_footer(raw: dict[str, Any] | None, published_page_ids: set[UUID]) -> dict | None:
    """Check the footer and return it normalised, rich text cleaned; None removes it (FR-086..088).

    At most 3 columns of at most 8 links, at most 8 social links (each with an optional boolean
    ``enabled``; disabled ones are left out of the public read), titles and link labels of at
    most 40 characters, external addresses https:/mailto:/tel: (social: https:). The terms,
    privacy, Source code, and About links are drawn by the client and never stored, so they
    can be neither removed nor renamed by construction; any other footer key is refused.
    """
    if raw is None:
        return None
    allowed = {"text", "columns", "social", "showAddress", "showContact", "showHours"}
    if not isinstance(raw, dict):
        raise _problem(422, None, "footer", "Unexpected footer field")
    for key in raw:
        if key in LOCKED_FOOTER_KEYS:
            raise _problem(
                422, "locked_entry", f"footer.{key}", "This footer link cannot be changed"
            )
    if set(raw) - allowed:
        raise _problem(422, None, "footer", "Unexpected footer field")
    result: dict[str, Any] = {"text": _footer_text(raw.get("text"))}
    columns = raw.get("columns") or []
    if not isinstance(columns, list):
        raise _problem(422, None, "footer.columns", "Expected a list")
    if len(columns) > FOOTER_COLUMNS_MAX:
        raise _problem(422, "too_many_items", "footer.columns", "At most 3 columns")
    result["columns"] = []
    for c_index, column in enumerate(columns):
        path = f"footer.columns[{c_index}]"
        if not isinstance(column, dict) or set(column) != {"title", "links"}:
            raise _problem(422, None, path, "Invalid footer column")
        title = _localized_text(column["title"], f"{path}.title", FOOTER_TITLE_MAX, required=True)
        links = column["links"]
        if not isinstance(links, list):
            raise _problem(422, None, f"{path}.links", "Expected a list")
        if len(links) > FOOTER_LINKS_MAX:
            raise _problem(422, "too_many_items", f"{path}.links", "At most 8 links per column")
        kept = [
            _footer_link(link, f"{path}.links[{l_index}]", published_page_ids)
            for l_index, link in enumerate(links)
        ]
        result["columns"].append({"title": title, "links": [link for link in kept if link]})
    social = raw.get("social") or []
    if not isinstance(social, list):
        raise _problem(422, None, "footer.social", "Expected a list")
    if len(social) > FOOTER_SOCIAL_MAX:
        raise _problem(422, "too_many_items", "footer.social", "At most 8 social links")
    result["social"] = []
    for index, item in enumerate(social):
        path = f"footer.social[{index}]"
        if not isinstance(item, dict) or not {"network", "url"} <= set(item) <= {
            "network",
            "url",
            "enabled",
        }:
            raise _problem(422, None, path, "Invalid social link")
        if item["network"] not in SOCIAL_NETWORKS:
            raise _problem(422, None, f"{path}.network", "Unknown social network")
        url = _check_url(item["url"], f"{path}.url", schemes=("https://",))
        entry = {"network": item["network"], "url": url}
        if "enabled" in item:
            if not isinstance(item["enabled"], bool):
                raise _problem(422, None, f"{path}.enabled", "Expected true or false")
            entry["enabled"] = item["enabled"]
        result["social"].append(entry)
    for flag in ("showAddress", "showContact", "showHours"):
        value = raw.get(flag, False)
        if not isinstance(value, bool):
            raise _problem(422, None, f"footer.{flag}", "Expected true or false")
        result[flag] = value
    return result


def footer_media_ids(footer: dict[str, Any] | None) -> list[UUID]:
    """Images embedded in the (already validated) footer text, for ``appearance_footer`` refs.

    Pass the result to ``replace_media_references(session, "appearance_footer", row.id,
    row.state, ...)`` in the save transaction, once per state written.
    """
    text = (footer or {}).get("text") or {}
    found: dict[UUID, None] = {}
    for language in ("fr", "en"):
        for raw_id in media_ids(text.get(language) or ""):
            if (parsed := _uuid(raw_id)) is not None:
                found[parsed] = None
    return list(found)


async def check_footer_media(session: AsyncSession, footer: dict[str, Any] | None) -> None:
    """Refuse footer images that are not stored (422 ``media_not_allowed``, field path).

    Only owners edit the appearance, and an owner may use any stored image (FR-027c).
    """
    text = (footer or {}).get("text") or {}
    for language in ("fr", "en"):
        for raw_id in media_ids(text.get(language) or ""):
            parsed = _uuid(raw_id)
            if parsed is None or await session.get(MediaAsset, parsed) is None:
                raise _problem(
                    422,
                    "media_not_allowed",
                    f"footer.text.{language}",
                    "This image cannot be used here",
                )


async def sync_footer_media_references(session: AsyncSession) -> None:
    """Rewrite the ``appearance_footer`` references of every stored state (FR-027d).

    Rows are keyed by the appearance row id and the row's state, so draft, published, and
    previous each hold their own set. Runs in the caller's transaction after each write;
    references of rows that no longer exist are removed.
    """
    await session.flush()
    rows = list((await session.scalars(select(StudioAppearance))).all())
    await session.execute(
        delete(MediaReference).where(
            MediaReference.item_kind == "appearance_footer",
            MediaReference.item_id.not_in([row.id for row in rows]),
        )
    )
    for row in rows:
        # A row that changed state (published -> previous) leaves its old rows behind.
        await session.execute(
            delete(MediaReference).where(
                MediaReference.item_kind == "appearance_footer",
                MediaReference.item_id == row.id,
                MediaReference.item_state != row.state,
            )
        )
        stored = await _stored_ids(session, footer_media_ids(row.footer))
        await replace_media_references(session, "appearance_footer", row.id, row.state, stored)


async def _stored_ids(session: AsyncSession, ids: list[UUID]) -> list[UUID]:
    if not ids:
        return []
    found = set(await session.scalars(select(MediaAsset.id).where(MediaAsset.id.in_(ids))))
    return [media_id for media_id in ids if media_id in found]


def normalise_home_sections(entries: list[Any]) -> list[dict[str, Any]]:
    """Add the keys that came after the list was stored.

    The four pre-010 keys gain `pricing` (visible, after `teachers`); a list that then has
    every key but `next_class` gains it first, visible (feature 010, T176), so existing studios
    keep the band right after the hero. Any other list is returned unchanged; stored lists are
    normalised this way on read.
    """
    result = [dict(entry) for entry in entries]
    keys = [entry.get("key") for entry in result]
    pre_010 = [key for key in HOME_SECTION_KEYS if key not in ("pricing", "next_class")]
    if len(keys) == len(pre_010) and sorted(map(str, keys)) == sorted(pre_010):
        result.insert(keys.index("teachers") + 1, {"key": "pricing", "visible": True})
        keys = [entry.get("key") for entry in result]
    without_band = [key for key in HOME_SECTION_KEYS if key != "next_class"]
    if len(keys) == len(without_band) and sorted(map(str, keys)) == sorted(without_band):
        result.insert(0, {"key": "next_class", "visible": True})
    return result


def _valid_home_section(entry: Any) -> bool:
    """`{key, visible}`, plus an optional `count` (1-12, a real int) on `upcoming_classes` only."""
    if not isinstance(entry, dict) or not {"key", "visible"} <= set(entry):
        return False
    if set(entry) - {"key", "visible", "count"} or not isinstance(entry["visible"], bool):
        return False
    if "count" not in entry:
        return True
    count = entry["count"]
    return (
        entry["key"] == "upcoming_classes"
        and isinstance(count, int)
        and not isinstance(count, bool)
        and 1 <= count <= 12
    )


def validate_home_sections(entries: list[Any]) -> list[dict[str, Any]]:
    """The home sections in display order, each listed once (FR-025).

    Accepts all six keys, or the lists from before `next_class` / `pricing` (see
    :func:`normalise_home_sections`). Anything else is `appearance.home_sections_invalid`.
    """
    valid = all(_valid_home_section(entry) for entry in entries) and sorted(
        str(entry["key"]) for entry in normalise_home_sections(entries)
    ) == sorted(HOME_SECTION_KEYS)
    if not valid:
        raise _problem(
            422,
            "appearance.home_sections_invalid",
            "homeSections",
            "List each home-page section exactly once",
        )
    return [
        {"key": entry["key"], "visible": entry["visible"]}
        | ({"count": entry["count"]} if "count" in entry else {})
        for entry in normalise_home_sections(entries)
    ]


async def published_pages(session: AsyncSession) -> list[ContentPage]:
    """Published information pages in their navigation order (as on the public site)."""
    return list(
        (
            await session.scalars(
                select(ContentPage)
                .where(ContentPage.status == "published")
                .order_by(ContentPage.navigation_position, ContentPage.slug, ContentPage.id)
            )
        ).all()
    )


def resolve_footer(footer: dict[str, Any] | None, pages: list[ContentPage]) -> dict | None:
    """The stored footer without links to pages that are no longer published (as in menus)."""
    if footer is None:
        return None
    published = {str(page.id) for page in pages}
    columns = [
        {
            **column,
            "links": [
                link
                for link in column["links"]
                if link.get("kind") != "page" or link.get("pageId") in published
            ],
        }
        for column in footer.get("columns", [])
    ]
    return {**footer, "columns": columns}


def public_footer(footer: dict[str, Any] | None, pages: list[ContentPage]) -> dict | None:
    """The footer for visitors: also without the social links the owner switched off (T103)."""
    resolved = resolve_footer(footer, pages)
    if resolved is None:
        return None
    social = [item for item in resolved.get("social", []) if item.get("enabled", True)]
    return {**resolved, "social": social}


def resolve_menu(
    config: Iterable[dict[str, Any]], pages: list[ContentPage]
) -> list[dict[str, Any]]:
    """Reconcile a stored menu with the published pages (research §6; 007 entry shape).

    1. Entries of pages that are no longer published are dropped; the others keep their order.
       External entries are kept as stored.
    2. A missing fixed route is inserted, visible, after the fixed routes that precede it in
       the default order.
    3. Published pages the config does not mention are appended, visible, in navigation order.

    Each entry comes back as ``{kind, id, visible, locked, label}`` plus ``url`` (external) or
    ``page`` (page). Home and Schedule always come back visible and ``locked``.
    """
    by_id = {str(page.id): page for page in pages}
    entries: list[dict[str, Any]] = []
    seen: set[tuple[str, str]] = set()
    for entry in config:
        kind, entry_id = entry.get("kind"), entry.get("id")
        if not isinstance(entry_id, str) or (kind, entry_id) in seen:
            continue
        if (
            (kind == "route" and entry_id not in FIXED_MENU_KEYS)
            or (kind == "page" and entry_id not in by_id)
            or (kind == "external" and not isinstance(entry.get("url"), str))
            or kind not in ("route", "page", "external")
        ):
            continue
        seen.add((kind, entry_id))
        entries.append({**entry, "visible": bool(entry.get("visible", True))})
    for index, key in enumerate(FIXED_MENU_KEYS):
        if ("route", key) in seen:
            continue
        position = 0
        for earlier in FIXED_MENU_KEYS[:index]:
            for at, entry in enumerate(entries):
                if (entry["kind"], entry["id"]) == ("route", earlier):
                    position = max(position, at + 1)
        entries.insert(position, {"kind": "route", "id": key, "visible": True})
        seen.add(("route", key))
    for page in pages:
        if ("page", str(page.id)) not in seen:
            entries.append({"kind": "page", "id": str(page.id), "visible": True})
            seen.add(("page", str(page.id)))

    resolved = []
    for entry in entries:
        locked = entry["kind"] == "route" and entry["id"] in LOCKED_MENU_KEYS
        item: dict[str, Any] = {
            "kind": entry["kind"],
            "id": entry["id"],
            "visible": True if locked else entry["visible"],
            "locked": locked,
            "label": entry.get("label"),
        }
        if entry["kind"] == "external":
            item["url"] = entry["url"]
        if entry["kind"] == "page":
            page = by_id[entry["id"]]
            if page.navigation_label:
                label = localized(page.navigation_label, page.navigation_label_en)
            else:
                label = localized(page.title, page.title_en)
            item["page"] = {"id": str(page.id), "slug": page.slug, "label": label}
        resolved.append(item)
    return resolved


# ---------------------------------------------------------------------------------------------
# Rows and versions


def iris_default_values(intensity: str = "subtle") -> dict[str, Any]:
    """The original Iris appearance: Iris palette, default menu and sections, no images.

    ``subtle`` is today's look (published default, restore); a studio's first draft passes
    ``balanced`` (FR-098).
    """
    preset = palette.PRESETS["iris"]
    return {
        "palette_kind": "preset",
        "preset_id": "iris",
        "main_color": preset.main,
        "accent_color": preset.accent,
        "tokens": palette.preset_tokens("iris", preset.secondary, intensity, "neutral", "main"),
        "contrast_passes": True,
        "menu": [dict(entry) for entry in DEFAULT_MENU],
        "home_sections": [dict(entry) for entry in DEFAULT_HOME_SECTIONS],
        "announcement": None,
        "footer": None,
        "secondary_color": preset.secondary,
        "color_intensity": intensity,
        "header_color": "neutral",
        "footer_color": "main",
        "logo_asset_id": None,
        "icon_asset_id": None,
    }


def values_of(row: StudioAppearance | None) -> dict[str, Any]:
    """The appearance fields of a row, or the Iris default when there is no row."""
    if row is None:
        return iris_default_values()
    values = {field: getattr(row, field) for field in APPEARANCE_FIELDS}
    if not set(palette.ROLE_NAMES) <= set(values["tokens"]["light"]):
        # Stored before 007: add the colour roles (``subtle`` aliases for migrated rows).
        values["tokens"] = palette.add_roles(
            values["tokens"],
            values["main_color"],
            values["accent_color"],
            values["secondary_color"],
            values["color_intensity"],
            values["header_color"],
            values["footer_color"],
        )
    return values


async def load_states(session: AsyncSession) -> dict[str, StudioAppearance]:
    """Every stored state (draft, published, previous) keyed by state."""
    rows = await session.scalars(select(StudioAppearance))
    return {row.state: row for row in rows}


async def lock_draft(session: AsyncSession) -> StudioAppearance:
    """The draft row, locked for update; recreated from the default if it is missing."""
    draft = await session.scalar(
        select(StudioAppearance).where(StudioAppearance.state == "draft").with_for_update()
    )
    if draft is None:
        draft = StudioAppearance(state="draft", version=1, **iris_default_values("balanced"))
        session.add(draft)
        await session.flush()
    return draft


def check_version(draft: StudioAppearance, if_match: str, *, name_change: bool = False) -> None:
    """Refuse a write made from a stale screen (FR-018).

    With ``name_change`` (draft saves, FR-082a) the 412 also carries ``changedAt`` and
    ``changedBy`` (``displayName`` is filled in by the route, which can ask Identity).
    """
    try:
        expected = int(if_match.strip().removeprefix("W/").strip('"'))
    except ValueError:
        expected = -1
    if expected != draft.version:
        extension: dict[str, Any] | None = None
        if name_change and draft.updated_at is not None:
            extension = {"changedAt": draft.updated_at.isoformat()}
            if draft.updated_by_user_id is not None:
                extension["changedBy"] = {
                    "userId": str(draft.updated_by_user_id),
                    "displayName": None,
                }
        raise _problem(
            412,
            "appearance.version_conflict",
            None,
            "The appearance was changed by someone else; reload and retry",
            extension=extension,
        )


def _touch(draft: StudioAppearance, principal: Principal) -> None:
    draft.version += 1
    draft.updated_by_user_id = principal.user_id


async def _assets_in_use(session: AsyncSession, ids: set[UUID]) -> set[UUID]:
    if not ids:
        return set()
    rows = await session.scalars(
        select(StudioAppearance).where(
            or_(StudioAppearance.logo_asset_id.in_(ids), StudioAppearance.icon_asset_id.in_(ids))
        )
    )
    used: set[UUID] = set()
    for row in rows:
        used |= {row.logo_asset_id, row.icon_asset_id} & ids  # type: ignore[arg-type]
    return used


async def _delete_unreferenced(session: AsyncSession, candidates: Iterable[UUID | None]) -> None:
    """Delete brand assets that no appearance row references any more (research §8)."""
    ids = {asset_id for asset_id in candidates if asset_id is not None}
    await session.flush()
    for asset_id in ids - await _assets_in_use(session, ids):
        asset = await session.get(BrandAsset, asset_id)
        if asset is not None:
            await session.delete(asset)


async def _replace_draft(
    session: AsyncSession, draft: StudioAppearance, values: dict[str, Any], principal: Principal
) -> None:
    old_assets = (draft.logo_asset_id, draft.icon_asset_id)
    for field, value in values.items():
        setattr(draft, field, value)
    _touch(draft, principal)
    await _delete_unreferenced(session, old_assets)
    await sync_footer_media_references(session)


# ---------------------------------------------------------------------------------------------
# Operations


async def save_draft(
    session: AsyncSession, principal: Principal, body: AppearanceDraftInput, if_match: str
) -> StudioAppearance:
    """Save palette, menu, and home sections into the shared draft (failing contrast allowed)."""
    draft = await lock_draft(session)
    check_version(draft, if_match, name_change=True)
    current = {field: getattr(draft, field) for field in COLOUR_FIELDS.values()}
    sent = {name: getattr(body, name) for name in COLOUR_FIELDS if name in body.model_fields_set}
    settings = parse_colour_settings(sent, current)
    values = parse_palette(body.palette, settings, explicit_secondary="secondaryColor" in sent)
    page_ids = {page.id for page in await published_pages(session)}
    values["menu"] = validate_menu(body.menu, page_ids)
    if "announcement" in body.model_fields_set:
        values["announcement"] = validate_announcement(body.announcement)
    if "footer" in body.model_fields_set:
        values["footer"] = validate_footer(body.footer, page_ids)
        await check_footer_media(session, values["footer"])
    values["home_sections"] = validate_home_sections(body.homeSections)
    for field, value in values.items():
        setattr(draft, field, value)
    _touch(draft, principal)
    await sync_footer_media_references(session)
    return draft


async def _revalidate_007_fields(session: AsyncSession, values: dict[str, Any]) -> None:
    """Publishing re-checks the menu, announcement, and footer with the save codes (FR-082).

    A page archived since the save is dropped by ``validate_menu``/``validate_footer``; the
    published copy keeps what the check returns.
    """
    page_ids = {page.id for page in await published_pages(session)}
    values["menu"] = validate_menu(values["menu"], page_ids)
    values["announcement"] = validate_announcement(values["announcement"])
    values["footer"] = validate_footer(values["footer"], page_ids)


async def publish(
    session: AsyncSession,
    principal: Principal,
    if_match: str,
    audit: AuditWriter,
    request_id: str,
) -> tuple[int, int]:
    """Publish the draft; returns ``(published_version, previous_version)``.

    Refused with ``422 appearance.contrast_failed`` while a check fails (FR-005) and with
    ``503 appearance.audit_unavailable`` when the security log cannot record it (FR-002).
    """
    draft = await lock_draft(session)
    check_version(draft, if_match)
    draft_values = values_of(draft)
    await _revalidate_007_fields(session, draft_values)
    failing = [c.as_dict() for c in contrast_checks(draft_values) if not c.passes]
    if failing:
        # FR-101: the failing pairs are named by the items; the nearest compliant shade of each
        # entered colour is offered next to them.
        raise _problem(
            422,
            "appearance.contrast_failed",
            None,
            "Some colour combinations do not reach the required contrast",
            items=failing,
            extension={
                "suggestions": palette.suggest(
                    draft_values["main_color"],
                    draft_values["accent_color"],
                    draft_values["secondary_color"],
                    draft_values["color_intensity"],
                    draft_values["header_color"],
                    draft_values["footer_color"],
                )
            },
        )
    states = await load_states(session)
    current, previous = states.get("published"), states.get("previous")
    previous_version = current.version if current else 0
    published_version = previous_version + 1
    try:
        await audit.record_audit(
            "appearance.published",
            actor_id=principal.user_id,
            request_id=request_id,
            metadata={
                "published_version": published_version,
                "previous_version": previous_version,
            },
        )
    except AuditUnavailable:
        raise _problem(
            503,
            "appearance.audit_unavailable",
            None,
            "Publishing could not be recorded; nothing was changed",
        ) from None

    dropped_assets: tuple[UUID | None, ...] = ()
    if previous is not None:
        dropped_assets = (previous.logo_asset_id, previous.icon_asset_id)
        await session.delete(previous)
        await session.flush()
    if current is not None:
        current.state = "previous"
        await session.flush()
    session.add(
        StudioAppearance(
            state="published",
            version=published_version,
            updated_by_user_id=principal.user_id,
            published_by_user_id=principal.user_id,
            published_at=datetime.now(UTC),
            **values_of(draft),
        )
    )
    _touch(draft, principal)
    await _delete_unreferenced(session, dropped_assets)
    await sync_footer_media_references(session)
    return published_version, previous_version


async def discard_draft(
    session: AsyncSession, principal: Principal, if_match: str
) -> StudioAppearance:
    """Reset the draft to the published appearance, or to the Iris default (US3 AS3)."""
    draft = await lock_draft(session)
    check_version(draft, if_match)
    states = await load_states(session)
    await _replace_draft(session, draft, values_of(states.get("published")), principal)
    return draft


async def restore_default(
    session: AsyncSession, principal: Principal, if_match: str
) -> StudioAppearance:
    """Reset the whole draft to the original Iris appearance (research §4)."""
    draft = await lock_draft(session)
    check_version(draft, if_match)
    await _replace_draft(session, draft, iris_default_values(), principal)
    return draft


async def restore_previous(
    session: AsyncSession, principal: Principal, if_match: str
) -> StudioAppearance:
    """Copy the previously published appearance into the draft (US3 AS4)."""
    draft = await lock_draft(session)
    check_version(draft, if_match)
    previous = (await load_states(session)).get("previous")
    if previous is None:
        raise _problem(
            409, "appearance.no_previous", None, "No previous appearance has been published"
        )
    await _replace_draft(session, draft, values_of(previous), principal)
    return draft


async def set_brand_image(
    session: AsyncSession,
    principal: Principal,
    kind: str,
    data: bytes | None,
    if_match: str,
) -> StudioAppearance:
    """Upload (``data``) or remove (``None``) the draft logo or icon (FR-022 to FR-024).

    The version is checked before the image is decoded, and a refused image changes nothing.
    """
    draft = await lock_draft(session)
    check_version(draft, if_match)
    field = "logo_asset_id" if kind == "logo" else "icon_asset_id"
    old_asset = getattr(draft, field)
    new_asset_id: UUID | None = None
    if data is not None:
        try:
            encoded = logo_variant(data) if kind == "logo" else icon_variants(data)
        except ImageRejected as rejected:
            raise _problem(rejected.status, rejected.code, "file", rejected.detail) from None
        asset = BrandAsset(
            kind=kind,
            content_type=encoded.content_type,
            data=encoded.data,
            data_small=encoded.data_small,
            width=encoded.width,
            height=encoded.height,
            uploaded_by_user_id=principal.user_id,
        )
        session.add(asset)
        await session.flush()
        new_asset_id = asset.id
    setattr(draft, field, new_asset_id)
    _touch(draft, principal)
    await _delete_unreferenced(session, (old_asset,))
    return draft


def has_unpublished_changes(draft: StudioAppearance, published: StudioAppearance | None) -> bool:
    """Whether the draft differs from what visitors see (US3 AS2)."""
    return values_of(draft) != values_of(published)


# ---------------------------------------------------------------------------------------------
# Read models


def _image(asset: BrandAsset | None) -> dict[str, Any] | None:
    if asset is None:
        return None
    return {"id": str(asset.id), "width": asset.width, "height": asset.height}


def _colour_settings(values: dict[str, Any]) -> dict[str, Any]:
    """The ``ColorSettings`` members of a response (pre-007 rows read subtle and neutral)."""
    return {name: values[field] for name, field in COLOUR_FIELDS.items()}


async def appearance_response(
    session: AsyncSession, values: dict[str, Any], version: int, pages: list[ContentPage]
) -> dict[str, Any]:
    """The ``Appearance`` shape (every resolved menu entry, hidden ones included)."""
    logo = (
        await session.get(BrandAsset, values["logo_asset_id"]) if values["logo_asset_id"] else None
    )
    icon = (
        await session.get(BrandAsset, values["icon_asset_id"]) if values["icon_asset_id"] else None
    )
    if values["palette_kind"] == "preset":
        palette_value: dict[str, Any] = {"kind": "preset", "presetId": values["preset_id"]}
    else:
        palette_value = {
            "kind": "custom",
            "main": values["main_color"],
            "accent": values["accent_color"],
        }
    return {
        "palette": palette_value,
        "main": values["main_color"],
        "accent": values["accent_color"],
        "tokens": values["tokens"],
        "contrastPasses": values["contrast_passes"],
        "checks": [check.as_dict() for check in contrast_checks(values)],
        "menu": resolve_menu(values["menu"], pages),
        "homeSections": normalise_home_sections(values["home_sections"]),
        "announcement": values["announcement"],
        "footer": resolve_footer(values["footer"], pages),
        **_colour_settings(values),
        "logo": _image(logo),
        "icon": _image(icon),
        "version": version,
    }


def presets_response() -> list[dict[str, Any]]:
    """The ready-made palettes with their French and English names (FR-003)."""
    return [
        {
            "id": preset.id,
            "name": localized(preset.name_fr, preset.name_en),
            "main": preset.main,
            "accent": preset.accent,
            "secondary": preset.secondary,
        }
        for preset in palette.PRESETS.values()
    ]


async def editor_response(session: AsyncSession) -> dict[str, Any]:
    """The ``AppearanceEditor`` shape for the owner's Appearance screen."""
    states = await load_states(session)
    draft = states.get("draft") or await lock_draft(session)
    published = states.get("published")
    pages = await published_pages(session)
    return {
        "draft": await appearance_response(session, values_of(draft), draft.version, pages),
        "published": (
            {
                "version": published.version,
                "publishedAt": published.published_at.isoformat()
                if published.published_at
                else None,
                "publishedBy": str(published.published_by_user_id),
            }
            if published
            else None
        ),
        "hasUnpublishedChanges": has_unpublished_changes(draft, published),
        "hasPrevious": "previous" in states,
        "presets": presets_response(),
    }


async def published_state(session: AsyncSession) -> StudioAppearance | None:
    """The published row, if any (reads only; drafts never reach visitors)."""
    return await session.scalar(
        select(StudioAppearance).where(StudioAppearance.state == "published")
    )


async def secondary_language_enabled(session: AsyncSession) -> bool:
    """Whether English is offered (FR-052); true when no studio row exists yet."""
    value = await session.scalar(select(Studio.secondary_language_enabled))
    return True if value is None else bool(value)


async def studio_name(session: AsyncSession) -> str:
    """The studio's current name for headers and the boot fragment (FR-077); empty if unset."""
    return await session.scalar(select(Studio.name)) or ""


async def published_response(session: AsyncSession) -> dict[str, Any]:
    """The ``PublishedAppearance`` shape: visible menu entries and sections only (FR-012)."""
    row = await published_state(session)
    values = values_of(row)
    pages = await published_pages(session)
    logo = (
        await session.get(BrandAsset, values["logo_asset_id"]) if values["logo_asset_id"] else None
    )
    return {
        "isDefault": row is None,
        "version": row.version if row else 0,
        "tokens": values["tokens"],
        "menu": [entry for entry in resolve_menu(values["menu"], pages) if entry["visible"]],
        "homeSections": [
            {"key": entry["key"], "visible": True}
            | ({"count": entry["count"]} if "count" in entry else {})
            for entry in normalise_home_sections(values["home_sections"])
            if entry["visible"]
        ],
        "announcement": values["announcement"],
        "footer": public_footer(values["footer"], pages),
        **_colour_settings(values),
        "logo": _image(logo),
        "hasIcon": values["icon_asset_id"] is not None,
        "secondaryLanguageEnabled": await secondary_language_enabled(session),
        "studioName": await studio_name(session),
    }
