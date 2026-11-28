"""Shared rich-text sanitiser for pages, news, studio introduction, teacher bios, and footer.

One allowlist everywhere (feature 007, FR-027): ``p br h2 h3 strong em ul ol li a[href]
img[data-media-id alt]`` plus ``blockquote``, which content stored before 007 may contain.
Saving is strict: a link whose scheme is not allowed is refused with
``link_scheme_not_allowed`` before anything is sanitised. Display of older stored content is
lenient (``strict=False``): such links are simply dropped. ``bleach`` does the cleaning.
"""

from __future__ import annotations

import re
from collections.abc import Iterator
from html import unescape
from html.parser import HTMLParser
from typing import Any

from bleach.html5lib_shim import Filter
from bleach.sanitizer import Cleaner

FOOTER_TEXT_MAX_CHARS = 2000
LINK_SCHEME_NOT_ALLOWED = "link_scheme_not_allowed"
TEXT_TOO_LONG = "text_too_long"
MAP_INVALID = "rich_text.map_invalid"
MAP_MISMATCH = "rich_text.map_mismatch"
MAP_NOT_ALLOWED = "rich_text.map_not_allowed"
MAP_MAX_PER_BODY = 3
MAP_LABEL_MAX_CHARS = 80
MAP_ADDRESS_MAX_CHARS = 200

ALLOWED_TAGS = frozenset(
    {"a", "blockquote", "br", "em", "h2", "h3", "img", "li", "ol", "p", "strong", "ul"}
)
ALLOWED_ATTRIBUTES = {"a": ["href", "title"], "img": ["data-media-id", "alt"]}
_MAP_ATTRIBUTES = [
    "data-iris-map",
    "data-lat",
    "data-lon",
    "data-zoom",
    "data-label",
    "data-address",
]
_LAT = re.compile(r"-?\d{1,2}(\.\d{1,6})?")
_LON = re.compile(r"-?\d{1,3}(\.\d{1,6})?")
_ZOOM = re.compile(r"\d{1,2}")
_EXTERNAL_SCHEMES = ("https:", "mailto:", "tel:")
_CONTROL = re.compile(r"[\x00-\x20\x7f]+")


class RichTextError(ValueError):
    """The text broke a rich-text rule; ``code`` is the stable problem code."""

    def __init__(self, code: str, field: str) -> None:
        super().__init__(f"{code}: {field}")
        self.code = code
        self.field = field


def _link_allowed(href: str) -> bool:
    value = _CONTROL.sub("", unescape(href)).lower()
    if value.startswith("//"):
        return False
    if value.startswith("/") or value.startswith("#"):
        return True
    return value.startswith(_EXTERNAL_SCHEMES)


def _is_external(href: str) -> bool:
    return _CONTROL.sub("", unescape(href)).lower().startswith("https:")


def _map_attrs_valid(values: dict[str, str | None]) -> bool:
    """The map attribute rules: coordinates, zoom 10-19, label and address lengths."""
    lat, lon, zoom = values.get("data-lat"), values.get("data-lon"), values.get("data-zoom")
    if not (lat and _LAT.fullmatch(lat) and -90 <= float(lat) <= 90):
        return False
    if not (lon and _LON.fullmatch(lon) and -180 <= float(lon) <= 180):
        return False
    if not (zoom and _ZOOM.fullmatch(zoom) and 10 <= int(zoom) <= 19):
        return False
    label, address = values.get("data-label") or "", values.get("data-address") or ""
    return len(label) <= MAP_LABEL_MAX_CHARS and len(address) <= MAP_ADDRESS_MAX_CHARS


class _MapScanner(HTMLParser):
    """Collect the map elements of a body and whether each one has content inside."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.maps: list[tuple[dict[str, str | None], bool]] = []
        self._open = False

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        values = dict(attrs)
        if self._open:
            self.maps[-1] = (self.maps[-1][0], True)
        elif tag == "div" and "data-iris-map" in values:
            self.maps.append((values, False))
            self._open = True

    def handle_startendtag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        was_open = self._open
        self.handle_starttag(tag, attrs)
        if not was_open:
            self._open = False

    def handle_data(self, data: str) -> None:
        if self._open and data.strip():
            self.maps[-1] = (self.maps[-1][0], True)

    def handle_endtag(self, tag: str) -> None:
        if tag == "div":
            self._open = False


def _scan_maps(html: str) -> list[tuple[dict[str, str | None], bool]]:
    scanner = _MapScanner()
    scanner.feed(html)
    scanner.close()
    return scanner.maps


def map_signature(html: str) -> list[tuple[str, str, str]]:
    """``(lat, lon, zoom)`` of each map element, in order (for the cross-language check)."""
    return [
        (v.get("data-lat") or "", v.get("data-lon") or "", v.get("data-zoom") or "")
        for v, _ in _scan_maps(html)
    ]


class _Scanner(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.hrefs: list[str] = []
        self.media: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        values = dict(attrs)
        if tag == "a" and values.get("href") is not None:
            self.hrefs.append(values["href"] or "")
        if tag == "img" and values.get("data-media-id"):
            self.media.append(values["data-media-id"] or "")

    handle_startendtag = handle_starttag  # type: ignore[assignment]


def _scan(html: str) -> _Scanner:
    scanner = _Scanner()
    scanner.feed(html)
    scanner.close()
    return scanner


class _PolicyFilter(Filter):
    """Force ``rel``/``target`` on external links and drop images without a media id."""

    def __iter__(self) -> Iterator[dict[str, Any]]:
        for token in super().__iter__():
            kind, name = token.get("type"), token.get("name")
            if kind in ("StartTag", "EmptyTag") and name == "img":
                if not token["data"].get((None, "data-media-id")):
                    continue
            if kind == "StartTag" and name == "a":
                href = token["data"].get((None, "href"))
                if href and _is_external(href):
                    token["data"][(None, "rel")] = "noopener noreferrer"
                    token["data"][(None, "target")] = "_blank"
            yield token


class _MapFilter(Filter):
    """Keep valid, empty map elements; unwrap every other ``div`` and drop invalid maps."""

    def __iter__(self) -> Iterator[dict[str, Any]]:
        in_map = False
        stack: list[bool] = []
        for token in super().__iter__():
            kind, name = token.get("type"), token.get("name")
            if name != "div" or kind not in ("StartTag", "EndTag", "EmptyTag"):
                if not in_map:
                    yield token
                continue
            if kind == "EndTag":
                kept = stack.pop() if stack else False
                if kept:
                    in_map = False
                    yield token
                continue
            if in_map:
                continue
            values = {key[1]: value for key, value in token["data"].items()}
            kept = "data-iris-map" in values and _map_attrs_valid(values)
            if kind == "StartTag":
                stack.append(kept)
            if kept:
                in_map = kind == "StartTag"
                yield token


_CLEANER = Cleaner(
    tags=ALLOWED_TAGS,
    attributes=ALLOWED_ATTRIBUTES,
    protocols={"https", "mailto", "tel"},
    strip=True,
    filters=[_PolicyFilter],
)


_MAP_CLEANER = Cleaner(
    tags=ALLOWED_TAGS | {"div"},
    attributes={**ALLOWED_ATTRIBUTES, "div": _MAP_ATTRIBUTES},
    protocols={"https", "mailto", "tel"},
    strip=True,
    filters=[_PolicyFilter, _MapFilter],
)


def _check_maps(body: str, field: str, allow_map: bool) -> None:
    maps = _scan_maps(body)
    if not maps:
        return
    if not allow_map:
        raise RichTextError(MAP_NOT_ALLOWED, field)
    if len(maps) > MAP_MAX_PER_BODY or any(
        children or not _map_attrs_valid(values) for values, children in maps
    ):
        raise RichTextError(MAP_INVALID, field)


def sanitize_rich_text(
    body: str, *, field: str, strict: bool = True, allow_map: bool = False
) -> str:
    """Return the allowlisted subset of ``body``.

    ``strict`` refuses disallowed link schemes with :class:`RichTextError`; otherwise those
    links are dropped (used when sanitising stored content on display).

    ``allow_map`` (content pages only) keeps ``<div data-iris-map ...></div>`` map elements.
    Saving refuses a map where it is not allowed (``rich_text.map_not_allowed``) or a map that
    breaks the rules (``rich_text.map_invalid``); display drops such elements.
    """
    if strict:
        _check_maps(body, field, allow_map)
    if strict and any(not _link_allowed(href) for href in _scan(body).hrefs):
        raise RichTextError(LINK_SCHEME_NOT_ALLOWED, field)
    return (_MAP_CLEANER if allow_map else _CLEANER).clean(body)


def sanitize_footer_text(body: str, *, field: str) -> str:
    """Sanitise footer text and enforce the limit of 2,000 characters of HTML."""
    if len(body) > FOOTER_TEXT_MAX_CHARS:
        raise RichTextError(TEXT_TOO_LONG, field)
    return sanitize_rich_text(body, field=field)


def media_ids(html: str) -> list[str]:
    """Return the media ids of the images kept after sanitising, in order, without repeats."""
    kept = _scan(_CLEANER.clean(html)).media
    return list(dict.fromkeys(kept))


__all__ = [
    "FOOTER_TEXT_MAX_CHARS",
    "RichTextError",
    "map_signature",
    "media_ids",
    "sanitize_footer_text",
    "sanitize_rich_text",
]
