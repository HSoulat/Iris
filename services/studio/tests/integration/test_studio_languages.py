"""Secondary-language switch on the studio settings (feature 007, US7, FR-052 to FR-059)."""

import asyncio
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import uuid4

import pytest
from fixtures.appearance import recording_audit
from fixtures.booking_api import booking_api, headers, migrated_url
from fixtures.planning import teacher_headers

from studio.models import StudioPresentation

STUDIO = "/api/v1/admin/studio"
APPEARANCE = "/api/v1/appearance"


@pytest.fixture
def database_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url("sqlite", tmp_path, monkeypatch)


def test_owner_changes_the_flag_and_each_change_is_audited(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, _):
            owner_id = uuid4()
            owner = teacher_headers(owner_id, owner=True)
            with recording_audit() as audit:
                assert (await client.get(STUDIO, headers=owner)).json()[
                    "secondaryLanguageEnabled"
                ] is True
                same = await client.patch(
                    STUDIO, json={"secondaryLanguageEnabled": True}, headers=owner
                )
                assert same.status_code == 200, same.text
                assert audit.calls == []

                off = await client.patch(
                    STUDIO, json={"secondaryLanguageEnabled": False}, headers=owner
                )
                assert off.status_code == 200, off.text
                assert off.json()["secondaryLanguageEnabled"] is False
                again = await client.patch(
                    STUDIO, json={"secondaryLanguageEnabled": False}, headers=owner
                )
                assert again.json()["secondaryLanguageEnabled"] is False
                assert len(audit.calls) == 1

                on = await client.patch(
                    STUDIO, json={"secondaryLanguageEnabled": True}, headers=owner
                )
                assert on.json()["secondaryLanguageEnabled"] is True
                assert [c["eventType"] for c in audit.calls] == ["studio.languages_changed"] * 2
                assert [c["metadata"] for c in audit.calls] == [
                    {"secondaryLanguageEnabled": 0},
                    {"secondaryLanguageEnabled": 1},
                ]
                assert audit.calls[0]["actorId"] == owner_id
                public = await client.get("/api/v1/studio")
                assert public.json()["secondaryLanguageEnabled"] is True

    asyncio.run(scenario())


def test_audit_failure_changes_nothing(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, _):
            owner = teacher_headers(uuid4(), owner=True)
            with recording_audit(fail=True):
                response = await client.patch(
                    STUDIO, json={"secondaryLanguageEnabled": False}, headers=owner
                )
                assert response.status_code == 503
            assert (await client.get(STUDIO, headers=owner)).json()[
                "secondaryLanguageEnabled"
            ] is True

    asyncio.run(scenario())


def test_published_appearance_carries_the_flag_and_the_etag_follows_it(
    database_url: str,
) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, _):
            owner = teacher_headers(uuid4(), owner=True)
            first = await client.get(APPEARANCE)
            assert first.json()["secondaryLanguageEnabled"] is True
            etag = first.headers["etag"]
            assert (await client.get(APPEARANCE)).headers["etag"] == etag
            cached = await client.get(APPEARANCE, headers={"If-None-Match": etag})
            assert cached.status_code == 304

            with recording_audit():
                await client.patch(STUDIO, json={"secondaryLanguageEnabled": False}, headers=owner)
                second = await client.get(APPEARANCE)
                assert second.json()["secondaryLanguageEnabled"] is False
                assert second.headers["etag"] != etag
                stale = await client.get(APPEARANCE, headers={"If-None-Match": etag})
                assert stale.status_code == 200
                await client.patch(STUDIO, json={"secondaryLanguageEnabled": True}, headers=owner)
            assert (await client.get(APPEARANCE)).headers["etag"] == etag

    asyncio.run(scenario())


def test_boot_fragment_carries_the_flag(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, _):
            owner = teacher_headers(uuid4(), owner=True)
            fragment = "/api/v1/appearance/boot-fragment"
            assert '"secondaryLanguageEnabled":true' in (await client.get(fragment)).text
            with recording_audit():
                await client.patch(STUDIO, json={"secondaryLanguageEnabled": False}, headers=owner)
            html = (await client.get(fragment)).text
            assert '"secondaryLanguageEnabled":false' in html
            assert '"studioName":"Iris"' in html

    asyncio.run(scenario())


def _class_body() -> dict[str, object]:
    start = datetime.now(UTC) + timedelta(days=5)
    return {
        "title": "Vinyasa",
        "titleEn": "Vinyasa flow",
        "startsAt": start.isoformat(),
        "endsAt": (start + timedelta(hours=1)).isoformat(),
        "capacity": 8,
    }


def test_updates_leaving_out_english_keep_it_while_english_is_off(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            owner = teacher_headers(uuid4(), owner=True)
            owner_roles = headers(uuid4(), roles="owner")
            with recording_audit():
                off = await client.patch(
                    STUDIO, json={"secondaryLanguageEnabled": False}, headers=owner
                )
                assert off.status_code == 200

            # Class
            created = (
                await client.post("/api/v1/classes", json=_class_body(), headers=owner_roles)
            ).json()
            put = await client.patch(
                f"/api/v1/classes/{created['id']}",
                json={"title": "Vinyasa doux"},
                headers={**owner_roles, "If-Match": f'"{created["version"]}"'},
            )
            assert put.status_code == 200, put.text
            assert put.json()["title"] == {"fr": "Vinyasa doux", "en": "Vinyasa flow"}
            put = await client.patch(
                f"/api/v1/classes/{created['id']}",
                json={"titleEn": "Soft flow"},
                headers={**owner_roles, "If-Match": f'"{put.json()["version"]}"'},
            )
            assert put.json()["title"]["en"] == "Soft flow"

            # Page
            page = (
                await client.post(
                    "/api/v1/admin/pages",
                    json={
                        "slug": "about",
                        "title": "A propos",
                        "titleEn": "About",
                        "body": "<p>Bonjour</p>",
                        "bodyEn": "<p>Hello</p>",
                    },
                    headers=owner_roles,
                )
            ).json()
            edited = await client.patch(
                f"/api/v1/admin/pages/{page['id']}",
                json={"title": "Le studio"},
                headers={**owner_roles, "If-Match": f'"{page["version"]}"'},
            )
            assert edited.status_code == 200, edited.text
            assert edited.json()["title"] == {"fr": "Le studio", "en": "About"}
            assert edited.json()["body"]["en"] == "<p>Hello</p>"
            edited = await client.patch(
                f"/api/v1/admin/pages/{page['id']}",
                json={"titleEn": "The studio"},
                headers={**owner_roles, "If-Match": f'"{edited.json()["version"]}"'},
            )
            assert edited.json()["title"]["en"] == "The studio"

            # News
            post = (
                await client.post(
                    "/api/v1/admin/news",
                    json={
                        "title": "Rentrée",
                        "titleEn": "Back to school",
                        "body": "<p>Oui</p>",
                        "bodyEn": "<p>Yes</p>",
                    },
                    headers=owner_roles,
                )
            ).json()
            edited = await client.patch(
                f"/api/v1/admin/news/{post['id']}",
                json={"title": "Septembre"},
                headers={**owner_roles, "If-Match": f'"{post["version"]}"'},
            )
            assert edited.status_code == 200, edited.text
            assert edited.json()["title"] == {"fr": "Septembre", "en": "Back to school"}
            edited = await client.patch(
                f"/api/v1/admin/news/{post['id']}",
                json={"bodyEn": "<p>Sure</p>"},
                headers={**owner_roles, "If-Match": f'"{edited.json()["version"]}"'},
            )
            assert edited.json()["body"]["en"] == "<p>Sure</p>"

            # Presentation draft
            async with sessions() as session, session.begin():
                session.add(
                    StudioPresentation(
                        state="draft",
                        tagline="Souffle",
                        tagline_en="Breath",
                        introduction="<p>Intro</p>",
                        introduction_en="<p>Intro en</p>",
                        practical_info={},
                        updated_by_user_id=uuid4(),
                        version=1,
                    )
                )
            saved = await client.put(
                "/api/v1/admin/presentation",
                json={"tagline": {"fr": "Respirer"}},
                headers=owner | {"If-Match": '"1"'},
            )
            assert saved.status_code == 200, saved.text
            assert saved.json()["tagline"] == {"fr": "Respirer", "en": "Breath"}
            assert saved.json()["introduction"]["en"] == "<p>Intro en</p>"
            saved = await client.put(
                "/api/v1/admin/presentation",
                json={"tagline": {"fr": "Respirer", "en": "Breathe"}},
                headers=owner | {"If-Match": '"2"'},
            )
            assert saved.json()["tagline"]["en"] == "Breathe"

            # Teacher bio
            teacher_id = uuid4()
            path = f"/api/v1/admin/teachers/{teacher_id}/profile"
            first = await client.put(path, json={"bio": "Bio", "bioEn": "Bio en"}, headers=owner)
            assert first.status_code == 200, first.text
            second = await client.put(path, json={"bio": "Bio 2"}, headers=owner)
            assert second.json()["bio"] == {"fr": "Bio 2", "en": "Bio en"}
            third = await client.put(path, json={"bioEn": "Bio en 2"}, headers=owner)
            assert third.json()["bio"] == {"fr": "Bio 2", "en": "Bio en 2"}

    asyncio.run(scenario())
