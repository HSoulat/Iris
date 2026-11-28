"""Public teacher profiles (FR-010): published and active only, never contact details."""

from uuid import uuid4

from fixtures.migrated import migrated_database_url, run_public  # noqa: F401
from fixtures.public_catalog import build_public_catalog_fixture

from studio.models import MediaAsset, TeacherProfile


def test_lists_published_profiles_of_active_teachers_only(
    migrated_database_url: str,  # noqa: F811
) -> None:
    active, draft_only, revoked = uuid4(), uuid4(), uuid4()
    photo = MediaAsset(
        id=uuid4(),
        alt_text="Portrait de Maya",
        variant_480=b"a",
        variant_960=b"b",
        variant_1600=b"c",
        width=960,
        height=960,
        uploaded_by_user_id=uuid4(),
    )
    records = [
        *build_public_catalog_fixture().records,
        photo,
        TeacherProfile(
            teacher_user_id=active,
            bio="Yoga doux",
            bio_en="Gentle yoga",
            photo_media_id=photo.id,
            published=True,
        ),
        TeacherProfile(teacher_user_id=draft_only, bio="Pas encore", published=False),
        # Identity no longer lists this teacher: the profile must disappear.
        TeacherProfile(teacher_user_id=revoked, bio="Partie", published=True),
    ]
    names = {active: "Maya Chen", draft_only: "Léa Martin"}

    async def scenario(client, _sessions) -> None:
        response = await client.get("/api/v1/teachers")
        assert response.status_code == 200, response.text
        items = response.json()["items"]
        assert items == [
            {
                "teacherId": str(active),
                "displayName": "Maya Chen",
                "bio": {"fr": "Yoga doux", "en": "Gentle yoga"},
                "photo": {
                    "id": str(photo.id),
                    "altText": {"fr": "Portrait de Maya", "en": None},
                    "width": 960,
                    "height": 960,
                },
            }
        ]
        assert "@" not in response.text

    run_public(migrated_database_url, records, scenario, names)


def test_empty_list_without_published_profiles(migrated_database_url: str) -> None:  # noqa: F811
    async def scenario(client, _sessions) -> None:
        response = await client.get("/api/v1/teachers")
        assert response.status_code == 200
        assert response.json() == {"items": []}

    run_public(migrated_database_url, list(build_public_catalog_fixture().records), scenario)
