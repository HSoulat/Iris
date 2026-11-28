"""Owner draft, save, and publish of the studio presentation, and teacher profiles
(002 T120, FR-029)."""

import asyncio
from collections.abc import Iterator
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from fixtures.booking_api import booking_api, migrated_url
from fixtures.planning import teacher_headers
from sqlalchemy import select

from studio.models import MediaAsset, StudioPresentation, TeacherProfile

DRAFT = "/api/v1/admin/presentation"
PUBLISH = "/api/v1/admin/presentation/publish"


@pytest.fixture
def database_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url("sqlite", tmp_path, monkeypatch)


def match(version: int) -> dict[str, str]:
    return {"If-Match": f'"{version}"'}


async def seed_rows(sessions, *, draft: bool = True, published: bool = True) -> None:
    async with sessions() as session, session.begin():
        for state, present in (("draft", draft), ("published", published)):
            if present:
                session.add(
                    StudioPresentation(
                        state=state,
                        tagline=f"Tagline {state}",
                        introduction=f"<p>Intro {state}</p>",
                        practical_info={},
                        updated_by_user_id=uuid4(),
                        version=1,
                    )
                )


async def add_media(sessions, *, alt: str | None) -> UUID:
    media_id = uuid4()
    async with sessions() as session, session.begin():
        session.add(
            MediaAsset(
                id=media_id,
                alt_text=alt,
                variant_480=b"a",
                variant_960=b"b",
                variant_1600=b"c",
                width=1600,
                height=900,
                uploaded_by_user_id=uuid4(),
            )
        )
    return media_id


def test_owner_reads_and_saves_the_draft_with_if_match(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            await seed_rows(sessions)
            owner = teacher_headers(uuid4(), owner=True)
            read = await client.get(DRAFT, headers=owner)
            assert read.status_code == 200, read.text
            assert read.json()["state"] == "draft"
            assert read.json()["version"] == 1
            assert read.headers["etag"] == '"1"'

            payload = {
                "tagline": {"fr": "Respirer", "en": "Breathe"},
                "introduction": {
                    "fr": "<p>Bienvenue<script>alert(1)</script></p>",
                    "en": "<p onclick='x()'>Welcome</p>",
                },
                "practicalInfo": {
                    "address": "1 rue des Lilas",
                    "directions": {"fr": "Métro", "en": "Metro"},
                    "openingNotes": {"fr": "Fermé le dimanche", "en": None},
                },
            }
            saved = await client.put(DRAFT, json=payload, headers=owner | match(1))
            assert saved.status_code == 200, saved.text
            body = saved.json()
            assert body["version"] == 2
            assert body["tagline"] == {"fr": "Respirer", "en": "Breathe"}
            assert body["introduction"] == {
                "fr": "<p>Bienvenuealert(1)</p>",
                "en": "<p>Welcome</p>",
            }
            assert body["practicalInfo"]["address"] == "1 rue des Lilas"
            assert body["practicalInfo"]["directions"] == {"fr": "Métro", "en": "Metro"}

            stale = await client.put(DRAFT, json=payload, headers=owner | match(1))
            assert stale.status_code == 412
            assert stale.json()["code"] == "content_version_conflict"
            assert "changedAt" in stale.json()
            assert set(stale.json()["changedBy"]) == {"userId", "displayName"}
            missing = await client.put(DRAFT, json=payload, headers=owner)
            assert missing.status_code == 422
            empty = await client.put(DRAFT, json={}, headers=owner | match(2))
            assert empty.status_code == 422
            long_tagline = await client.put(
                DRAFT, json={"tagline": {"fr": "x" * 141}}, headers=owner | match(2)
            )
            assert long_tagline.status_code == 422

    asyncio.run(scenario())


def test_visitors_keep_the_published_row_until_publish_copies_the_draft(
    database_url: str,
) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            await seed_rows(sessions)
            owner = teacher_headers(uuid4(), owner=True)
            hero = await add_media(sessions, alt="Salle")
            saved = await client.put(
                DRAFT,
                json={"tagline": {"fr": "Nouveau"}, "heroMediaId": str(hero)},
                headers=owner | match(1),
            )
            assert saved.status_code == 200, saved.text
            assert saved.json()["heroImage"]["id"] == str(hero)

            public = await client.get("/api/v1/presentation")
            assert public.json()["tagline"]["fr"] == "Tagline published"
            assert public.json()["heroImage"] is None

            published = await client.post(PUBLISH, headers=owner)
            assert published.status_code == 200, published.text
            assert published.json()["state"] == "published"
            public = await client.get("/api/v1/presentation")
            assert public.json()["tagline"]["fr"] == "Nouveau"
            assert public.json()["heroImage"]["id"] == str(hero)

            async with sessions() as session:
                rows = {r.state: r for r in await session.scalars(select(StudioPresentation))}
            assert set(rows) == {"draft", "published"}
            assert rows["published"].hero_media_id == hero
            assert rows["draft"].tagline == "Nouveau"

    asyncio.run(scenario())


def test_publish_creates_the_published_row_when_none_exists(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            await seed_rows(sessions, published=False)
            owner = teacher_headers(uuid4(), owner=True)
            assert (await client.get("/api/v1/presentation")).status_code == 404
            assert (await client.post(PUBLISH, headers=owner)).status_code == 200
            assert (await client.get("/api/v1/presentation")).status_code == 200

    asyncio.run(scenario())


def test_publish_refuses_a_hero_image_without_french_alt_text(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            await seed_rows(sessions)
            owner = teacher_headers(uuid4(), owner=True)
            hero = await add_media(sessions, alt=None)
            saved = await client.put(
                DRAFT, json={"heroMediaId": str(hero)}, headers=owner | match(1)
            )
            assert saved.status_code == 200, saved.text
            refused = await client.post(PUBLISH, headers=owner)
            assert refused.status_code == 422, refused.text
            assert refused.json()["code"] == "presentation.hero_alt_required"
            public = await client.get("/api/v1/presentation")
            assert public.json()["tagline"]["fr"] == "Tagline published"

            unknown = await client.put(
                DRAFT, json={"heroMediaId": str(uuid4())}, headers=owner | match(2)
            )
            assert unknown.status_code == 422

    asyncio.run(scenario())


def test_professor_cannot_read_save_or_publish_the_presentation(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            await seed_rows(sessions)
            professor = teacher_headers(uuid4())
            assert (await client.get(DRAFT, headers=professor)).status_code == 403
            saved = await client.put(
                DRAFT, json={"tagline": {"fr": "x"}}, headers=professor | match(1)
            )
            assert saved.status_code == 403
            assert (await client.post(PUBLISH, headers=professor)).status_code == 403

    asyncio.run(scenario())


def test_teacher_profile_owner_any_professor_own_only(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            photo = await add_media(sessions, alt="Portrait")
            professor_id, other_id = uuid4(), uuid4()
            path = "/api/v1/admin/teachers/{}/profile"
            payload = {
                "bio": "Enseigne depuis 10 ans",
                "bioEn": "Teaching for 10 years",
                "photoMediaId": str(photo),
                "published": True,
            }

            own = await client.put(
                path.format(professor_id), json=payload, headers=teacher_headers(professor_id)
            )
            assert own.status_code == 200, own.text
            body = own.json()
            assert body["teacherId"] == str(professor_id)
            assert body["bio"] == {"fr": "Enseigne depuis 10 ans", "en": "Teaching for 10 years"}
            assert body["photo"]["id"] == str(photo)
            assert body["published"] is True
            assert body["displayName"]

            denied = await client.put(
                path.format(other_id), json=payload, headers=teacher_headers(professor_id)
            )
            assert denied.status_code == 403

            owner = teacher_headers(uuid4(), owner=True)
            anyone = await client.put(
                path.format(other_id), json={"bio": "Bio", "published": False}, headers=owner
            )
            assert anyone.status_code == 200, anyone.text
            assert anyone.json()["published"] is False

            update = await client.put(
                path.format(other_id), json={"published": True}, headers=owner
            )
            assert update.json()["bio"]["fr"] == "Bio"

            too_long = await client.put(
                path.format(other_id), json={"bio": "x" * 601}, headers=owner
            )
            assert too_long.status_code == 422
            bad_photo = await client.put(
                path.format(other_id), json={"photoMediaId": str(uuid4())}, headers=owner
            )
            assert bad_photo.status_code == 422

            async with sessions() as session:
                stored = await session.get(TeacherProfile, other_id)
                assert stored.published is True

    asyncio.run(scenario())


def test_teacher_profile_admin_read_includes_unpublished(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            photo = await add_media(sessions, alt="Portrait")
            teacher_id = uuid4()
            path = f"/api/v1/admin/teachers/{teacher_id}/profile"
            owner = teacher_headers(uuid4(), owner=True)

            missing = await client.get(path, headers=owner)
            assert missing.status_code == 404

            saved = await client.put(
                path,
                json={
                    "bio": "Bio FR",
                    "bioEn": "Bio EN",
                    "photoMediaId": str(photo),
                    "published": False,
                },
                headers=teacher_headers(teacher_id),
            )
            assert saved.status_code == 200, saved.text

            for headers in (owner, teacher_headers(teacher_id)):
                read = await client.get(path, headers=headers)
                assert read.status_code == 200, read.text
                body = read.json()
                assert body["teacherId"] == str(teacher_id)
                assert body["bio"] == {"fr": "Bio FR", "en": "Bio EN"}
                assert body["photo"]["id"] == str(photo)
                assert body["published"] is False
                assert body["updatedAt"]
                assert "displayName" not in body

    asyncio.run(scenario())


def test_home_title_is_saved_published_cleared_and_limited(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            await seed_rows(sessions)
            owner = teacher_headers(uuid4(), owner=True)
            saved = await client.put(
                DRAFT,
                json={"homeTitle": " Bienvenue ", "homeTitleEn": "Welcome"},
                headers=owner | match(1),
            )
            assert saved.status_code == 200, saved.text
            assert saved.json()["homeTitle"] == "Bienvenue"
            assert saved.json()["homeTitleEn"] == "Welcome"

            public = await client.get("/api/v1/presentation")
            assert public.json()["homeTitle"] is None
            assert public.json()["homeTitleEn"] is None

            assert (await client.post(PUBLISH, headers=owner)).status_code == 200
            public = await client.get("/api/v1/presentation")
            assert public.json()["homeTitle"] == "Bienvenue"
            assert public.json()["homeTitleEn"] == "Welcome"

            too_long = await client.put(
                DRAFT, json={"homeTitle": "x" * 81}, headers=owner | match(2)
            )
            assert too_long.status_code == 422
            assert too_long.json()["field"] == "homeTitle"
            assert too_long.json()["code"] == "presentation.home_title_invalid"
            too_long_en = await client.put(
                DRAFT, json={"homeTitleEn": "x" * 81}, headers=owner | match(2)
            )
            assert too_long_en.json()["field"] == "homeTitleEn"
            exact = await client.put(DRAFT, json={"homeTitle": "x" * 80}, headers=owner | match(2))
            assert exact.status_code == 200, exact.text

            cleared = await client.put(
                DRAFT, json={"homeTitle": "", "homeTitleEn": None}, headers=owner | match(3)
            )
            assert cleared.json()["homeTitle"] is None
            assert cleared.json()["homeTitleEn"] is None
            assert (await client.post(PUBLISH, headers=owner)).status_code == 200
            public = await client.get("/api/v1/presentation")
            assert public.json()["homeTitle"] is None
            assert public.json()["homeTitleEn"] is None

    asyncio.run(scenario())


def test_home_title_save_without_recent_mfa_saves_nothing(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            await seed_rows(sessions)
            stale_mfa = teacher_headers(uuid4(), owner=True, mfa=False)
            denied = await client.put(
                DRAFT, json={"homeTitle": "Titre"}, headers=stale_mfa | match(1)
            )
            assert denied.status_code == 403, denied.text
            owner = teacher_headers(uuid4(), owner=True)
            draft = await client.get(DRAFT, headers=owner)
            assert draft.json()["homeTitle"] is None
            assert draft.json()["version"] == 1

    asyncio.run(scenario())
