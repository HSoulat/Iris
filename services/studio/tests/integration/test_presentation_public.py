"""Public studio presentation (FR-009, FR-029): only the published row reaches visitors."""

from uuid import uuid4

from fixtures.migrated import migrated_database_url, run_public  # noqa: F401
from fixtures.public_catalog import build_public_catalog_fixture

from studio.models import MediaAsset, StudioPresentation


def _presentation(state: str, tagline: str, **overrides) -> StudioPresentation:
    values = {
        "id": uuid4(),
        "state": state,
        "tagline": tagline,
        "introduction": "<p>Bienvenue <script>x</script></p>",
        "practical_info": {
            "address": "1 rue des Lilas",
            "directions": "Métro Lilas",
            "directions_en": "Lilas metro",
            "phone": "+33 1 00 00 00 00",
            "email": "hello@iris.test",
            "opening_notes": "Fermé le dimanche",
        },
        "updated_by_user_id": uuid4(),
    }
    return StudioPresentation(**(values | overrides))


def test_returns_only_the_published_presentation_as_localized_text(
    migrated_database_url: str,  # noqa: F811
) -> None:
    hero = MediaAsset(
        id=uuid4(),
        alt_text="Salle lumineuse",
        alt_text_en="Bright room",
        variant_480=b"a",
        variant_960=b"b",
        variant_1600=b"c",
        width=1600,
        height=900,
        uploaded_by_user_id=uuid4(),
    )
    records = [
        *build_public_catalog_fixture().records,
        hero,
        _presentation(
            "published",
            "Respirer ensemble",
            tagline_en="Breathe together",
            hero_media_id=hero.id,
        ),
        _presentation("draft", "Brouillon secret"),
    ]

    async def scenario(client, _sessions) -> None:
        response = await client.get("/api/v1/presentation")
        assert response.status_code == 200, response.text
        body = response.json()
        assert body["state"] == "published"
        assert body["tagline"] == {"fr": "Respirer ensemble", "en": "Breathe together"}
        assert body["introduction"] == {"fr": "<p>Bienvenue x</p>", "en": None}
        assert body["heroImage"] == {
            "id": str(hero.id),
            "altText": {"fr": "Salle lumineuse", "en": "Bright room"},
            "width": 1600,
            "height": 900,
        }
        info = body["practicalInfo"]
        assert info["address"] == "1 rue des Lilas"
        assert info["directions"] == {"fr": "Métro Lilas", "en": "Lilas metro"}
        assert info["openingNotes"] == {"fr": "Fermé le dimanche", "en": None}
        assert "Brouillon" not in response.text

    run_public(migrated_database_url, records, scenario)


def test_returns_404_when_nothing_is_published(migrated_database_url: str) -> None:  # noqa: F811
    records = [*build_public_catalog_fixture().records, _presentation("draft", "Brouillon")]

    async def scenario(client, _sessions) -> None:
        response = await client.get("/api/v1/presentation")
        assert response.status_code == 404
        assert response.headers["content-type"].startswith("application/problem+json")

    run_public(migrated_database_url, records, scenario)


def test_hero_image_is_null_without_media(migrated_database_url: str) -> None:  # noqa: F811
    records = [*build_public_catalog_fixture().records, _presentation("published", "Calme")]

    async def scenario(client, _sessions) -> None:
        body = (await client.get("/api/v1/presentation")).json()
        assert body["heroImage"] is None

    run_public(migrated_database_url, records, scenario)
