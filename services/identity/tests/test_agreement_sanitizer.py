"""Agreement rich text is stored through the same allowlist as studio's page content."""

import pytest

from identity.domain.agreement import sanitize


@pytest.mark.parametrize(
    ("raw", "forbidden"),
    [
        ("<p>ok</p><script>alert(1)</script>", "<script"),
        ("<p>ok</p><style>p{display:none}</style>", "<style"),
        ('<p onclick="x()">ok</p>', "onclick"),
        ('<a href="javascript:alert(1)">x</a>', "javascript:"),
        ('<img src="x" onerror="x()">', "<img"),
    ],
)
def test_dangerous_markup_is_stripped(raw: str, forbidden: str) -> None:
    assert forbidden not in sanitize(raw)


def test_allowed_tags_and_safe_links_are_kept() -> None:
    raw = (
        "<p>Hello <strong>you</strong> <em>there</em><br></p><ul><li>a</li></ul>"
        "<ol><li>b</li></ol><blockquote>q</blockquote>"
        '<a href="https://iris.example.test/x" title="t">link</a>'
    )
    assert sanitize(raw) == raw


def test_unlisted_tags_and_attributes_are_removed() -> None:
    cleaned = sanitize('<h1 class="x">Title</h1><a href="mailto:a@b.test" style="x">m</a>')
    assert "<h1" not in cleaned and "Title" in cleaned
    assert 'href="mailto:a@b.test"' in cleaned and "style" not in cleaned
