"""Content authorization and author lock-out (007 T075, FR-031, SC-007).

Professors edit only their own pages and news; offboarding sets ``author_access_ended_at`` on
their items so they stay locked out even after regaining the role. Denied cases change nothing.
"""

import asyncio
from collections.abc import Iterator
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from fixtures.booking_api import booking_api, migrated_url, student
from fixtures.planning import teacher_headers
from sqlalchemy import select

from studio.main import app
from studio.models import ContentPage, NewsPost

PAGES = "/api/v1/admin/pages"
NEWS = "/api/v1/admin/news"
AUTHOR = uuid4()
OTHER = uuid4()
OWNER = uuid4()
OFFBOARD = {"Authorization": "Bearer service:identity:studio.teachers.offboard"}


@pytest.fixture
def database_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url("sqlite", tmp_path, monkeypatch)


def etag(response) -> dict[str, str]:
    return {"If-Match": response.headers["ETag"]}


def page_body(**extra: object) -> dict[str, object]:
    return {"slug": f"page-{uuid4().hex[:8]}", "title": "Titre", "body": "<p>Corps</p>", **extra}


async def snapshot(sessions) -> list[tuple]:
    async with sessions() as session:
        pages = (await session.scalars(select(ContentPage).order_by(ContentPage.id))).all()
        posts = (await session.scalars(select(NewsPost).order_by(NewsPost.id))).all()
        return [(p.id, p.title, p.version, p.status) for p in pages] + [
            (n.id, n.title, n.version, n.status) for n in posts
        ]


async def create_items(client, headers) -> tuple[str, str, dict, dict]:
    page = await client.post(PAGES, json=page_body(), headers=headers)
    post = await client.post(NEWS, json={"title": "N", "body": "<p>a</p>"}, headers=headers)
    assert page.status_code == 201 and post.status_code == 201, (page.text, post.text)
    return page.json()["id"], post.json()["id"], etag(page), etag(post)


def test_denied_edits_change_nothing(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            page_id, news_id, page_tag, news_tag = await create_items(
                client, teacher_headers(OWNER, owner=True)
            )
            before = await snapshot(sessions)
            for name, headers, expected in [
                ("signed out", {}, 401),
                ("student", student(uuid4()), 403),
                ("professor", teacher_headers(AUTHOR), 403),
            ]:
                for url, tag in [(f"{PAGES}/{page_id}", page_tag), (f"{NEWS}/{news_id}", news_tag)]:
                    response = await client.patch(
                        url, json={"title": "Pris"}, headers={**headers, **tag}
                    )
                    assert response.status_code == expected, (name, url, response.text)
            # A professor's item is also off limits to another professor.
            mine_page, mine_news, mine_page_tag, mine_news_tag = await create_items(
                client, teacher_headers(AUTHOR)
            )
            before = await snapshot(sessions)
            for url, tag in [
                (f"{PAGES}/{mine_page}", mine_page_tag),
                (f"{NEWS}/{mine_news}", mine_news_tag),
            ]:
                response = await client.patch(
                    url, json={"title": "Pris"}, headers={**teacher_headers(OTHER), **tag}
                )
                assert response.status_code == 403, response.text
            assert await snapshot(sessions) == before

    asyncio.run(scenario())


def test_offboarded_author_is_locked_out_even_with_role_back(
    database_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    from integration.test_class_admin import _WorkloadVerifier

    monkeypatch.setattr(app.state, "workload_token_verifier", _WorkloadVerifier(), raising=False)

    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            page_id, news_id, page_tag, news_tag = await create_items(
                client, teacher_headers(AUTHOR)
            )
            published = await client.patch(
                f"{NEWS}/{news_id}",
                json={"status": "published"},
                headers={**teacher_headers(OWNER, owner=True), **news_tag},
            )
            assert published.status_code == 200, published.text
            news_tag = etag(published)
            other_page, other_news, _, _ = await create_items(client, teacher_headers(OTHER))

            done = await client.post(
                f"/internal/v1/studio/teachers/{AUTHOR}/cancel-unbooked-classes", headers=OFFBOARD
            )
            assert done.status_code == 200, done.text

            async with sessions() as session:
                page = await session.get(ContentPage, UUID(page_id))
                post = await session.get(NewsPost, UUID(news_id))
                assert page.author_access_ended_at is not None
                assert post.author_access_ended_at is not None
                assert post.status == "published"
                for model, item_id in [(ContentPage, other_page), (NewsPost, other_news)]:
                    untouched = await session.get(model, UUID(item_id))
                    assert untouched.author_access_ended_at is None
            before = await snapshot(sessions)

            # The same person, with the professor role granted again, is still refused.
            for url, tag in [(f"{PAGES}/{page_id}", page_tag), (f"{NEWS}/{news_id}", news_tag)]:
                response = await client.patch(
                    url, json={"title": "Retour"}, headers={**teacher_headers(AUTHOR), **tag}
                )
                assert response.status_code == 403, response.text
            assert await snapshot(sessions) == before

            # The owner still edits both; a professor's other items are unaffected.
            for url, tag in [(f"{PAGES}/{page_id}", page_tag), (f"{NEWS}/{news_id}", news_tag)]:
                response = await client.patch(
                    url,
                    json={"title": "Reprise"},
                    headers={**teacher_headers(OWNER, owner=True), **tag},
                )
                assert response.status_code == 200, response.text
            own = await client.patch(
                f"{PAGES}/{other_page}",
                json={"title": "Ok"},
                headers={
                    **teacher_headers(OTHER),
                    "If-Match": '"1"',
                },
            )
            assert own.status_code == 200, own.text

    asyncio.run(scenario())
