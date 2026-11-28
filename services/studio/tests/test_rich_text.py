"""Shared rich-text sanitiser: allowlist, link schemes, images, footer limit (feature 007)."""

from __future__ import annotations

import pytest

from studio.domain.rich_text import (
    FOOTER_TEXT_MAX_CHARS,
    RichTextError,
    media_ids,
    sanitize_footer_text,
    sanitize_rich_text,
)


def test_allowlisted_tags_are_kept() -> None:
    html = (
        "<h2>T</h2><h3>S</h3><p>a<br>b <strong>x</strong> <em>y</em></p>"
        "<ul><li>1</li></ul><ol><li>2</li></ol>"
    )
    assert sanitize_rich_text(html, field="body") == html.replace("<br>", "<br>")


@pytest.mark.parametrize(
    "html, expected",
    [
        ("<p>a</p><script>alert(1)</script>", "<p>a</p>alert(1)"),
        ('<p onclick="x()">a</p>', "<p>a</p>"),
        ('<p style="color:red">a</p>', "<p>a</p>"),
        ('<p>a</p><iframe src="https://example.org"></iframe>', "<p>a</p>"),
    ],
)
def test_unsafe_markup_is_removed(html: str, expected: str) -> None:
    assert sanitize_rich_text(html, field="body") == expected


@pytest.mark.parametrize(
    "href", ["https://example.org/x", "mailto:a@example.org", "tel:+33123456789", "/pages/about"]
)
def test_allowed_link_targets_pass(href: str) -> None:
    out = sanitize_rich_text(f'<a href="{href}">l</a>', field="body")
    assert f'href="{href}"' in out


@pytest.mark.parametrize(
    "href",
    [
        "http://example.org",
        "javascript:alert(1)",
        "data:text/html,x",
        "ftp://example.org/f",
        "//example.org",
    ],
)
def test_forbidden_link_targets_are_refused_with_the_field(href: str) -> None:
    with pytest.raises(RichTextError) as error:
        sanitize_rich_text(f'<a href="{href}">l</a>', field="bodyEn")
    assert error.value.code == "link_scheme_not_allowed"
    assert error.value.field == "bodyEn"


def test_external_links_get_rel_and_target() -> None:
    out = sanitize_rich_text('<a href="https://example.org">l</a>', field="body")
    assert 'rel="noopener noreferrer"' in out
    assert 'target="_blank"' in out


def test_internal_links_are_not_forced_external() -> None:
    assert "target" not in sanitize_rich_text('<a href="/pages/about">l</a>', field="body")


def test_only_images_with_media_id_survive() -> None:
    out = sanitize_rich_text(
        '<img src="https://example.org/x.png" alt="a"><img data-media-id="m1" alt="b" src="x">',
        field="body",
    )
    assert out == '<img data-media-id="m1" alt="b">'


def test_media_ids_are_returned_in_order_without_duplicates() -> None:
    html = '<img data-media-id="a"><p><img data-media-id="b"><img data-media-id="a"></p>'
    assert media_ids(html) == ["a", "b"]


def test_lenient_mode_strips_bad_links_instead_of_raising() -> None:
    out = sanitize_rich_text('<a href="javascript:x">l</a>', field="body", strict=False)
    assert "javascript" not in out
    assert "l" in out


def test_footer_text_limit_is_2000_characters_of_html() -> None:
    assert FOOTER_TEXT_MAX_CHARS == 2000
    ok = "<p>" + "a" * (2000 - 7) + "</p>"
    assert sanitize_footer_text(ok, field="footer.text") == ok
    with pytest.raises(RichTextError) as error:
        sanitize_footer_text(ok + "x", field="footer.text")
    assert error.value.field == "footer.text"
