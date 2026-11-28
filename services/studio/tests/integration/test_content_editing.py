"""Content editing (007 T074): round trips, English kept, stale saves, media references."""

import asyncio
import io
from collections.abc import Iterator
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from fixtures.booking_api import booking_api, migrated_url
from fixtures.planning import teacher_headers
from PIL import Image
from sqlalchemy import select

from studio.identity_directory import get_identity_directory
from studio.main import app
from studio.models import ContentPage, NewsPost, StudioPresentation, TeacherProfile
from studio.models.media import MediaReference
from studio.observability import registry

PAGES = "/api/v1/admin/pages"
NEWS = "/api/v1/admin/news"
MEDIA = "/api/v1/admin/media"
DRAFT = "/api/v1/admin/presentation"
OWNER = uuid4()
PROFESSOR = uuid4()
OTHER_PROFESSOR = uuid4()


@pytest.fixture
def database_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url("sqlite", tmp_path, monkeypatch)


def owner() -> dict[str, str]:
    return teacher_headers(OWNER, owner=True)


def professor(user_id: UUID = PROFESSOR) -> dict[str, str]:
    return teacher_headers(user_id)


def png() -> bytes:
    buffer = io.BytesIO()
    Image.new("RGB", (40, 30), (10, 120, 200)).save(buffer, format="PNG")
    return buffer.getvalue()


async def upload(client, headers: dict[str, str]) -> str:
    response = await client.post(
        MEDIA,
        files={"file": ("photo.png", png(), "application/octet-stream")},
        data={"altText": "Alt"},
        headers=headers,
    )
    assert response.status_code == 201, response.text
    return response.json()["id"]


def image(media_id: str) -> str:
    return f'<p><img data-media-id="{media_id}" alt="Alt"></p>'


ALL_TAGS = (
    "<h2>Titre</h2><h3>Sous-titre</h3><p>Un <strong>gras</strong> et <em>italique</em><br>"
    'ligne <a href="/pages/contact">lien</a> <a href="mailto:a@iris.test">mail</a></p>'
    "<ul><li>un</li></ul><ol><li>deux</li></ol>"
)


def conflicts(kind: str) -> float:
    labels = {"kind": kind}
    return registry.get_sample_value("iris_studio_content_save_conflicts_total", labels) or 0.0


def etag(response) -> dict[str, str]:
    return {"If-Match": response.headers["ETag"]}


def page_body(**extra: object) -> dict[str, object]:
    return {"slug": f"page-{uuid4().hex[:8]}", "title": "Titre", "body": "<p>Corps</p>", **extra}


class NoNames:
    """An Identity directory that cannot resolve anybody."""

    async def get_active_teacher_names(self, studio_id, teacher_ids):
        return {}


def test_page_and_news_round_trip_every_allowed_tag(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, _):
            media_id = await upload(client, owner())
            html = ALL_TAGS + image(media_id)
            created = await client.post(
                PAGES, json=page_body(body=html, bodyEn=html), headers=owner()
            )
            assert created.status_code == 201, created.text
            stored = created.json()["body"]["fr"]
            for tag in ("h2", "h3", "strong", "em", "br", "ul", "ol", "li", "a ", "img"):
                assert f"<{tag}" in stored
            assert f'data-media-id="{media_id}"' in stored
            updated = await client.patch(
                f"{PAGES}/{created.json()['id']}",
                json={"body": stored, "bodyEn": stored},
                headers={**owner(), **etag(created)},
            )
            assert updated.status_code == 200, updated.text
            assert updated.json()["body"] == {"fr": stored, "en": stored}

            post = await client.post(NEWS, json={"title": "N", "body": html}, headers=owner())
            assert post.status_code == 201, post.text
            news_body = post.json()["body"]["fr"]
            assert f'data-media-id="{media_id}"' in news_body
            again = await client.patch(
                f"{NEWS}/{post.json()['id']}",
                json={"body": news_body},
                headers={**owner(), "If-Match": f'"{post.json()["version"]}"'},
            )
            assert again.status_code == 200, again.text
            assert again.json()["body"]["fr"] == news_body

    asyncio.run(scenario())


def test_update_that_leaves_out_english_keeps_the_stored_english(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, _):
            page = await client.post(
                PAGES,
                json=page_body(titleEn="Title", bodyEn="<p>Body</p>", navigationLabelEn="Nav"),
                headers=owner(),
            )
            assert page.status_code == 201, page.text
            edited = await client.patch(
                f"{PAGES}/{page.json()['id']}",
                json={"title": "Nouveau", "body": "<p>Neuf</p>"},
                headers={**owner(), **etag(page)},
            )
            assert edited.status_code == 200, edited.text
            assert edited.json()["title"] == {"fr": "Nouveau", "en": "Title"}
            assert edited.json()["body"] == {"fr": "<p>Neuf</p>", "en": "<p>Body</p>"}

            post = await client.post(
                NEWS,
                json={"title": "N", "titleEn": "News", "body": "<p>a</p>", "bodyEn": "<p>b</p>"},
                headers=owner(),
            )
            changed = await client.patch(
                f"{NEWS}/{post.json()['id']}",
                json={"title": "N2"},
                headers={**owner(), "If-Match": f'"{post.json()["version"]}"'},
            )
            assert changed.status_code == 200, changed.text
            assert changed.json()["title"] == {"fr": "N2", "en": "News"}
            assert changed.json()["body"] == {"fr": "<p>a</p>", "en": "<p>b</p>"}

    asyncio.run(scenario())


def test_update_news_post_edits_it_and_records_the_editor(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            post = await client.post(
                NEWS, json={"title": "Avant", "body": "<p>a</p>"}, headers=professor()
            )
            assert post.status_code == 201, post.text
            news_id = UUID(post.json()["id"])
            async with sessions() as session:
                assert (await session.get(NewsPost, news_id)).updated_by_user_id == PROFESSOR

            edited = await client.patch(
                f"{NEWS}/{news_id}",
                json={"title": "Apres", "status": "published"},
                headers={**owner(), **etag(post)},
            )
            assert edited.status_code == 200, edited.text
            assert edited.json()["title"]["fr"] == "Apres"
            assert edited.json()["status"] == "published"
            assert edited.json()["version"] == 2
            assert edited.headers["ETag"] == '"2"'
            async with sessions() as session:
                stored = await session.get(NewsPost, news_id)
                assert stored.updated_by_user_id == OWNER
                assert stored.author_user_id == PROFESSOR

    asyncio.run(scenario())


def test_stale_page_save_gives_412_with_who_and_when_and_writes_nothing(
    database_url: str,
) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            page = await client.post(PAGES, json=page_body(), headers=professor())
            assert page.status_code == 201, page.text
            page_id = page.json()["id"]
            first = await client.patch(
                f"{PAGES}/{page_id}",
                json={"title": "Par moi"},
                headers={**owner(), **etag(page)},
            )
            assert first.status_code == 200, first.text

            before = conflicts("page")
            stale = await client.patch(
                f"{PAGES}/{page_id}",
                json={"title": "Perdu", "body": "<p>x</p>"},
                headers={**professor(), **etag(page)},
            )
            assert stale.status_code == 412, stale.text
            problem = stale.json()
            assert problem["code"] == "content_version_conflict"
            assert problem["changedAt"]
            assert problem["changedBy"]["userId"] == str(OWNER)
            assert problem["changedBy"]["displayName"]  # resolved by the directory stub
            assert conflicts("page") == before + 1
            async with sessions() as session:
                stored = await session.get(ContentPage, UUID(page_id))
                assert (stored.title, stored.body, stored.version) == ("Par moi", "<p>Corps</p>", 2)

    asyncio.run(scenario())


def test_stale_news_save_gives_412_and_counts_it(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            post = await client.post(NEWS, json={"title": "N", "body": "<p>a</p>"}, headers=owner())
            news_id = post.json()["id"]
            ok = await client.patch(
                f"{NEWS}/{news_id}", json={"title": "N2"}, headers={**owner(), **etag(post)}
            )
            assert ok.status_code == 200, ok.text
            before = conflicts("news")
            stale = await client.patch(
                f"{NEWS}/{news_id}", json={"title": "N3"}, headers={**owner(), **etag(post)}
            )
            assert stale.status_code == 412, stale.text
            assert stale.json()["code"] == "content_version_conflict"
            assert stale.json()["changedBy"]["userId"] == str(OWNER)
            assert stale.json()["changedAt"]
            assert conflicts("news") == before + 1
            async with sessions() as session:
                assert (await session.get(NewsPost, UUID(news_id))).title == "N2"

    asyncio.run(scenario())


def test_display_name_is_null_when_identity_cannot_resolve_the_person(
    database_url: str,
) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, _):
            app.dependency_overrides[get_identity_directory] = NoNames
            page = await client.post(PAGES, json=page_body(), headers=owner())
            await client.patch(
                f"{PAGES}/{page.json()['id']}",
                json={"title": "B"},
                headers={**owner(), **etag(page)},
            )
            stale = await client.patch(
                f"{PAGES}/{page.json()['id']}",
                json={"title": "C"},
                headers={**owner(), **etag(page)},
            )
            assert stale.status_code == 412, stale.text
            assert stale.json()["changedBy"] == {"userId": str(OWNER), "displayName": None}

    asyncio.run(scenario())


def test_unknown_image_and_unrelated_images_are_refused_for_a_professor(
    database_url: str,
) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            owner_media = await upload(client, owner())
            unknown = await client.post(
                PAGES, json=page_body(body=image(str(uuid4()))), headers=owner()
            )
            assert unknown.status_code == 422, unknown.text
            assert unknown.json()["code"] == "media_not_allowed"
            assert unknown.json()["field"] == "body"

            refused = await client.post(
                PAGES, json=page_body(bodyEn=image(owner_media)), headers=professor()
            )
            assert refused.status_code == 422, refused.text
            assert refused.json()["code"] == "media_not_allowed"
            assert refused.json()["field"] == "bodyEn"
            news = await client.post(
                NEWS, json={"title": "N", "body": image(owner_media)}, headers=professor()
            )
            assert news.status_code == 422 and news.json()["code"] == "media_not_allowed"
            async with sessions() as session:
                assert (await session.scalars(select(ContentPage))).first() is None
                assert (await session.scalars(select(NewsPost))).first() is None

            # the owner may use any stored image
            allowed = await client.post(
                PAGES, json=page_body(body=image(owner_media)), headers=owner()
            )
            assert allowed.status_code == 201, allowed.text

    asyncio.run(scenario())


def test_professor_may_use_own_uploads_and_images_already_in_their_items(
    database_url: str,
) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            own = await upload(client, professor())
            page = await client.post(PAGES, json=page_body(body=image(own)), headers=professor())
            assert page.status_code == 201, page.text

            # an image the owner uploaded becomes usable once one of the professor's items has it
            shared = await upload(client, owner())
            async with sessions() as session, session.begin():
                session.add(
                    MediaReference(
                        media_id=UUID(shared),
                        item_kind="page",
                        item_id=UUID(page.json()["id"]),
                        item_state="published",
                    )
                )
            reused = await client.post(
                NEWS, json={"title": "N", "body": image(shared)}, headers=professor()
            )
            assert reused.status_code == 201, reused.text
            other = await client.post(
                NEWS, json={"title": "N", "body": image(shared)}, headers=professor(OTHER_PROFESSOR)
            )
            assert other.status_code == 422, other.text

    asyncio.run(scenario())


def test_each_save_rewrites_the_item_media_references(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            first, second = await upload(client, owner()), await upload(client, owner())
            page = await client.post(
                PAGES, json=page_body(body=image(first), status="published"), headers=owner()
            )
            page_id = UUID(page.json()["id"])

            async def refs() -> set[tuple[str, str]]:
                async with sessions() as session:
                    rows = await session.scalars(
                        select(MediaReference).where(MediaReference.item_id == page_id)
                    )
                    return {(str(r.media_id), r.item_state) for r in rows}

            assert await refs() == {(first, "published")}
            edited = await client.patch(
                f"{PAGES}/{page_id}",
                json={"body": image(first) + image(second)},
                headers={**owner(), **etag(page)},
            )
            assert await refs() == {(first, "published"), (second, "published")}
            unpublished = await client.patch(
                f"{PAGES}/{page_id}",
                json={"bodyEn": "", "body": image(second), "status": "draft"},
                headers={**owner(), **etag(edited)},
            )
            assert unpublished.status_code == 200, unpublished.text
            assert await refs() == {(second, "draft")}

    asyncio.run(scenario())


def test_link_scheme_refusal_carries_the_field(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, _):
            bad = '<p><a href="javascript:alert(1)">x</a></p>'
            created = await client.post(PAGES, json=page_body(bodyEn=bad), headers=owner())
            assert created.status_code == 422, created.text
            assert created.json()["code"] == "link_scheme_not_allowed"
            assert created.json()["field"] == "bodyEn"
            post = await client.post(NEWS, json={"title": "N", "body": "<p>a</p>"}, headers=owner())
            patched = await client.patch(
                f"{NEWS}/{post.json()['id']}",
                json={"body": bad},
                headers={**owner(), **etag(post)},
            )
            assert patched.status_code == 422, patched.text
            assert patched.json()["code"] == "link_scheme_not_allowed"
            assert patched.json()["field"] == "body"

    asyncio.run(scenario())


# --- Presentation draft and teacher bios: implemented by T089b ---


async def seed_draft(sessions) -> None:
    async with sessions() as session, session.begin():
        session.add(
            StudioPresentation(
                state="draft",
                tagline="Tagline",
                introduction="<p>Intro</p>",
                practical_info={},
                updated_by_user_id=OWNER,
                version=1,
            )
        )


def test_introduction_round_trips_every_allowed_tag(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            await seed_draft(sessions)
            media_id = await upload(client, owner())
            html = ALL_TAGS + image(media_id)
            current = await client.get(DRAFT, headers=owner())
            saved = await client.put(
                DRAFT,
                json={"introduction": {"fr": html, "en": html}},
                headers={**owner(), **etag(current)},
            )
            assert saved.status_code == 200, saved.text
            stored = saved.json()["introduction"]["fr"]
            for tag in ("h2", "h3", "strong", "em", "ul", "ol", "li", "a ", "img"):
                assert f"<{tag}" in stored
            again = await client.put(
                DRAFT, json={"introduction": {"fr": stored}}, headers={**owner(), **etag(saved)}
            )
            assert again.json()["introduction"]["fr"] == stored
            assert again.json()["introduction"]["en"] == saved.json()["introduction"]["en"]

    asyncio.run(scenario())


def test_stale_presentation_draft_save_gives_content_version_conflict(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            await seed_draft(sessions)
            current = await client.get(DRAFT, headers=owner())
            first = await client.put(
                DRAFT, json={"tagline": {"fr": "Un"}}, headers={**owner(), **etag(current)}
            )
            assert first.status_code == 200, first.text
            before = conflicts("presentation")
            stale = await client.put(
                DRAFT, json={"tagline": {"fr": "Deux"}}, headers={**owner(), **etag(current)}
            )
            assert stale.status_code == 412, stale.text
            assert stale.json()["code"] == "content_version_conflict"
            assert stale.json()["changedAt"]
            assert stale.json()["changedBy"]["userId"] == str(OWNER)
            assert conflicts("presentation") == before + 1
            after = await client.get(DRAFT, headers=owner())
            assert after.json()["tagline"]["fr"] == "Un"

    asyncio.run(scenario())


def _profile(teacher_id: UUID) -> str:
    return f"/api/v1/admin/teachers/{teacher_id}/profile"


def test_teacher_bio_round_trips_and_checks_media(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            media_id = await upload(client, owner())
            html = ALL_TAGS
            saved = await client.put(
                _profile(PROFESSOR), json={"bio": html, "bioEn": html}, headers=professor()
            )
            assert saved.status_code == 200, saved.text
            stored = saved.json()["bio"]["fr"]
            for tag in ("h2", "h3", "strong", "em", "ul", "ol", "li", "a "):
                assert f"<{tag}" in stored
            refused = await client.put(
                _profile(PROFESSOR), json={"bio": image(media_id)}, headers=professor()
            )
            assert refused.status_code == 422, refused.text
            assert refused.json()["code"] == "media_not_allowed"
            async with sessions() as session:
                profile = await session.get(TeacherProfile, PROFESSOR)
                assert profile.bio == stored

    asyncio.run(scenario())


def test_stale_teacher_bio_save_gives_412_and_a_save_without_if_match_works(
    database_url: str,
) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            first = await client.put(
                _profile(PROFESSOR), json={"bio": "<p>Un</p>"}, headers=professor()
            )
            assert first.status_code == 200, first.text
            second = await client.put(
                _profile(PROFESSOR),
                json={"bio": "<p>Deux</p>"},
                headers={**owner(), **etag(first)},
            )
            assert second.status_code == 200, second.text
            before = conflicts("teacher_bio")
            stale = await client.put(
                _profile(PROFESSOR),
                json={"bio": "<p>Perdu</p>"},
                headers={**professor(), **etag(first)},
            )
            assert stale.status_code == 412, stale.text
            assert stale.json()["code"] == "content_version_conflict"
            assert stale.json()["changedBy"]["userId"] == str(OWNER)
            assert stale.json()["changedAt"]
            assert conflicts("teacher_bio") == before + 1
            async with sessions() as session:
                assert (await session.get(TeacherProfile, PROFESSOR)).bio == "<p>Deux</p>"

            # FR-029: this existing operation still accepts a save without If-Match
            free = await client.put(
                _profile(PROFESSOR), json={"bio": "<p>Libre</p>"}, headers=professor()
            )
            assert free.status_code == 200, free.text
            assert free.json()["bio"]["fr"] == "<p>Libre</p>"

    asyncio.run(scenario())
