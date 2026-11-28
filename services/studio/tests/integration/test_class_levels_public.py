"""Public class levels (FR-065): active levels in order, plus retired levels still in use."""

from datetime import UTC, datetime, timedelta
from uuid import uuid4

from fixtures.migrated import migrated_database_url, run_public  # noqa: F401
from fixtures.public_catalog import build_public_catalog_fixture

from studio.models import ClassLevel, ClassSession


def _class(level_id, starts_at: datetime) -> ClassSession:
    return ClassSession(
        teacher_user_id=uuid4(),
        title="Flow",
        level_id=level_id,
        starts_at=starts_at,
        ends_at=starts_at + timedelta(hours=1),
        studio_timezone="Europe/Paris",
        capacity=10,
        created_by_user_id=uuid4(),
    )


def test_lists_active_levels_and_retired_levels_with_upcoming_classes(
    migrated_database_url: str,  # noqa: F811
) -> None:
    now = datetime.now(UTC)
    in_use = ClassLevel(id=uuid4(), name_fr="Prénatal", position=10, status="retired")
    unused = ClassLevel(id=uuid4(), name_fr="Ancien", position=11, status="retired")
    past_only = ClassLevel(id=uuid4(), name_fr="Passé", position=12, status="retired")
    records = [
        *build_public_catalog_fixture().records,
        in_use,
        unused,
        past_only,
        _class(in_use.id, now + timedelta(days=3)),
        _class(past_only.id, now - timedelta(days=3)),
    ]

    async def scenario(client, _sessions) -> None:
        response = await client.get("/api/v1/class-levels")
        assert response.status_code == 200, response.text
        items = response.json()["items"]
        assert [item["name"]["fr"] for item in items] == [
            "Débutant",
            "Tous niveaux",
            "Intermédiaire",
            "Avancé",
            "Prénatal",
        ]
        assert items[0]["name"] == {"fr": "Débutant", "en": "Beginner"}
        assert items[-1]["status"] == "retired"
        assert items[-1]["name"] == {"fr": "Prénatal", "en": None}

    run_public(migrated_database_url, records, scenario)
