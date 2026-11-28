"""Map element in the rich-text sanitiser (feature 011, FR-021, FR-023)."""

from __future__ import annotations

import pytest

from studio.domain.rich_text import (
    RichTextError,
    map_signature,
    sanitize_footer_text,
    sanitize_rich_text,
)


def block(**overrides: str | None) -> str:
    attrs = {
        "data-lat": "48.85661",
        "data-lon": "2.35222",
        "data-zoom": "16",
        "data-label": "Studio Iris",
        "data-address": "12 rue de la Paix, 75002 Paris",
        **overrides,
    }
    rendered = " ".join(f'{k}="{v}"' for k, v in attrs.items() if v is not None)
    return f'<div data-iris-map="" {rendered}></div>'


def save(html: str, field: str = "body") -> str:
    return sanitize_rich_text(html, field=field, allow_map=True)


def test_map_element_is_kept_with_its_attributes() -> None:
    html = f"<p>Avant</p>{block()}<p>Après</p>"
    assert save(html) == html


def test_label_and_address_are_optional() -> None:
    html = block(**{"data-label": None, "data-address": None})
    assert save(html) == html


def test_other_divs_are_unwrapped_and_attributes_dropped() -> None:
    out = save('<div class="x" onclick="a()"><p>T</p></div>')
    assert out == "<p>T</p>"


@pytest.mark.parametrize(
    "overrides",
    [
        {"data-lat": "90.1"},
        {"data-lat": "-91"},
        {"data-lat": "1.1234567"},
        {"data-lat": "abc"},
        {"data-lat": None},
        {"data-lon": "180.5"},
        {"data-lon": "-181"},
        {"data-lon": None},
        {"data-zoom": "9"},
        {"data-zoom": "20"},
        {"data-zoom": "12.5"},
        {"data-zoom": None},
        {"data-label": "x" * 81},
        {"data-address": "x" * 201},
    ],
)
@pytest.mark.parametrize("field", ["body", "bodyEn"])
def test_invalid_attributes_are_refused_with_the_field(overrides, field: str) -> None:
    with pytest.raises(RichTextError) as caught:
        save(block(**overrides), field=field)
    assert caught.value.code == "rich_text.map_invalid"
    assert caught.value.field == field


def test_boundary_values_are_accepted() -> None:
    save(block(**{"data-lat": "-90", "data-lon": "180", "data-zoom": "10"}))
    save(block(**{"data-lat": "90", "data-lon": "-180", "data-zoom": "19"}))
    save(block(**{"data-label": "x" * 80, "data-address": "y" * 200}))


def test_children_are_refused() -> None:
    with pytest.raises(RichTextError) as caught:
        save(block().replace("></div>", "><p>x</p></div>"))
    assert caught.value.code == "rich_text.map_invalid"
    with pytest.raises(RichTextError):
        save(block().replace("></div>", ">texte</div>"))


def test_more_than_three_per_body_is_refused() -> None:
    save(block() * 3)
    with pytest.raises(RichTextError) as caught:
        save(block() * 4)
    assert caught.value.code == "rich_text.map_invalid"


def test_without_the_flag_saving_is_refused() -> None:
    with pytest.raises(RichTextError) as caught:
        sanitize_rich_text(block(), field="body")
    assert caught.value.code == "rich_text.map_not_allowed"
    assert caught.value.field == "body"


def test_footer_refuses_the_element() -> None:
    with pytest.raises(RichTextError) as caught:
        sanitize_footer_text(block(), field="footer")
    assert caught.value.code == "rich_text.map_not_allowed"


def test_display_without_the_flag_drops_the_element() -> None:
    assert (
        sanitize_rich_text(f"<p>a</p>{block()}", field="body", strict=False).strip() == "<p>a</p>"
    )


def test_display_with_the_flag_keeps_valid_and_drops_invalid_maps() -> None:
    good = block()
    out = sanitize_rich_text(
        good + block(**{"data-zoom": "3"}), field="body", strict=False, allow_map=True
    )
    assert out == good


def test_map_signature_lists_lat_lon_zoom_by_position() -> None:
    html = block() + "<p>x</p>" + block(**{"data-lat": "1", "data-zoom": "12"})
    assert map_signature(html) == [("48.85661", "2.35222", "16"), ("1", "2.35222", "12")]
    assert map_signature("<p>x</p>") == []
