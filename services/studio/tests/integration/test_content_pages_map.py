"""Map element through the content APIs (feature 011, FR-021, FR-023)."""

import asyncio
from uuid import uuid4

from fixtures.booking_api import booking_api
from fixtures.planning import teacher_headers

from integration.test_appearance_admin import DRAFT as APPEARANCE_DRAFT
from integration.test_appearance_admin import EDITOR, body, match
from integration.test_content_editing import (  # noqa: F401
    DRAFT,
    NEWS,
    PAGES,
    PROFESSOR,
    database_url,
    etag,
    owner,
    page_body,
    professor,
    seed_draft,
)

MAP = (
    '<div data-iris-map="" data-lat="48.85661" data-lon="2.35222" data-zoom="16" '
    'data-label="Studio Iris" data-address="12 rue de la Paix"></div>'
)
OTHER = MAP.replace('data-lat="48.85661"', 'data-lat="48.9"')


def test_pages_accept_the_element_on_create_and_update(database_url: str) -> None:  # noqa: F811
    async def scenario() -> None:
        async with booking_api(database_url) as (client, _):
            created = await client.post(
                PAGES, json=page_body(body=f"<p>a</p>{MAP}", bodyEn=MAP), headers=owner()
            )
            assert created.status_code == 201, created.text
            assert created.json()["body"]["fr"] == f"<p>a</p>{MAP}"
            edited = await client.patch(
                f"{PAGES}/{created.json()['id']}",
                json={"body": MAP + MAP, "bodyEn": MAP + MAP},
                headers={**owner(), **etag(created)},
            )
            assert edited.status_code == 200, edited.text
            assert edited.json()["version"] == created.json()["version"] + 1
            assert edited.json()["body"]["fr"] == MAP + MAP

    asyncio.run(scenario())


def test_mismatching_maps_in_both_languages_are_refused(database_url: str) -> None:  # noqa: F811
    async def scenario() -> None:
        async with booking_api(database_url) as (client, _):
            for fr, en in ((MAP, MAP + MAP), (MAP, OTHER), (MAP, "<p>x</p>")):
                refused = await client.post(
                    PAGES, json=page_body(body=fr, bodyEn=en), headers=owner()
                )
                assert refused.status_code == 422, refused.text
                assert refused.json()["code"] == "rich_text.map_mismatch"
                assert refused.json()["field"] == "bodyEn"
            only_fr = await client.post(PAGES, json=page_body(body=MAP), headers=owner())
            assert only_fr.status_code == 201, only_fr.text
            # Update compares the effective bodies: bodyEn is the stored one when absent.
            bad = await client.patch(
                f"{PAGES}/{only_fr.json()['id']}",
                json={"bodyEn": OTHER},
                headers={**owner(), **etag(only_fr)},
            )
            assert bad.status_code == 422, bad.text
            assert bad.json()["code"] == "rich_text.map_mismatch"
            ok = await client.patch(
                f"{PAGES}/{only_fr.json()['id']}",
                json={"bodyEn": MAP},
                headers={**owner(), **etag(only_fr)},
            )
            assert ok.status_code == 200, ok.text
            moved = await client.patch(
                f"{PAGES}/{only_fr.json()['id']}",
                json={"body": MAP + MAP},
                headers={**owner(), **etag(ok)},
            )
            assert moved.status_code == 422, moved.text
            assert moved.json()["code"] == "rich_text.map_mismatch"

    asyncio.run(scenario())


def test_invalid_map_in_a_page_is_refused_with_the_field(database_url: str) -> None:  # noqa: F811
    async def scenario() -> None:
        async with booking_api(database_url) as (client, _):
            bad = MAP.replace('data-zoom="16"', 'data-zoom="3"')
            refused = await client.post(PAGES, json=page_body(bodyEn=bad), headers=owner())
            assert refused.status_code == 422
            assert refused.json()["code"] == "rich_text.map_invalid"
            assert refused.json()["field"] == "bodyEn"

    asyncio.run(scenario())


def test_news_refuses_the_element(database_url: str) -> None:  # noqa: F811
    async def scenario() -> None:
        async with booking_api(database_url) as (client, _):
            for payload, field in (
                ({"title": "N", "body": MAP}, "body"),
                ({"title": "N", "body": "<p>a</p>", "bodyEn": MAP}, "bodyEn"),
            ):
                refused = await client.post(NEWS, json=payload, headers=owner())
                assert refused.status_code == 422, refused.text
                assert refused.json()["code"] == "rich_text.map_not_allowed"
                assert refused.json()["field"] == field
            post = await client.post(NEWS, json={"title": "N", "body": "<p>a</p>"}, headers=owner())
            patched = await client.patch(
                f"{NEWS}/{post.json()['id']}",
                json={"body": MAP},
                headers={**owner(), **etag(post)},
            )
            assert patched.status_code == 422
            assert patched.json()["code"] == "rich_text.map_not_allowed"

    asyncio.run(scenario())


def test_presentation_refuses_the_element(database_url: str) -> None:  # noqa: F811
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            await seed_draft(sessions)
            current = await client.get(DRAFT, headers=owner())
            saved = await client.put(
                DRAFT,
                json={"introduction": {"fr": MAP}},
                headers={**owner(), **etag(current)},
            )
            assert saved.status_code == 422, saved.text
            assert saved.json()["code"] == "rich_text.map_not_allowed"

    asyncio.run(scenario())


def test_public_page_returns_the_element(database_url: str) -> None:  # noqa: F811
    async def scenario() -> None:
        async with booking_api(database_url) as (client, _):
            created = await client.post(
                PAGES,
                json=page_body(slug="find-us", body=f"<p>a</p>{MAP}", status="published"),
                headers=owner(),
            )
            assert created.status_code == 201, created.text
            public = await client.get("/api/v1/pages/find-us")
            assert public.status_code == 200, public.text
            assert public.json()["body"]["fr"] == f"<p>a</p>{MAP}"

    asyncio.run(scenario())


def test_teacher_bio_refuses_the_element(database_url: str) -> None:  # noqa: F811
    async def scenario() -> None:
        async with booking_api(database_url) as (client, _):
            profile = f"/api/v1/admin/teachers/{PROFESSOR}/profile"
            for payload, field in (({"bio": MAP}, "bio"), ({"bioEn": MAP}, "bioEn")):
                refused = await client.put(profile, json=payload, headers=professor())
                assert refused.status_code == 422, refused.text
                assert refused.json()["code"] == "rich_text.map_not_allowed"
                assert refused.json()["field"] == field

    asyncio.run(scenario())


def test_footer_refuses_the_element(database_url: str) -> None:  # noqa: F811
    async def scenario() -> None:
        async with booking_api(database_url) as (client, _):
            headers = teacher_headers(uuid4(), owner=True)
            assert (await client.get(EDITOR, headers=headers)).status_code == 200
            refused = await client.put(
                APPEARANCE_DRAFT,
                json=body() | {"footer": {"text": {"fr": "<p>a</p>", "en": MAP}}},
                headers=headers | match(1),
            )
            assert refused.status_code == 422, refused.text
            assert refused.json()["code"] == "rich_text.map_not_allowed"
            assert refused.json()["field"] == "footer.text.en"

    asyncio.run(scenario())
