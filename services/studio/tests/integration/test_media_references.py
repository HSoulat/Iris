"""Media references and owner deletion of unused images (007 T076, FR-027d, research R17)."""

import asyncio
import os
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from fixtures.booking_api import booking_api, migrated_url, student
from fixtures.planning import teacher_headers
from sqlalchemy import select

from studio.api.support_actions import get_audit
from studio.domain.media import replace_media_references
from studio.identity_directory import AuditUnavailable
from studio.main import app
from studio.models import MediaAsset, StudioPresentation, TeacherProfile
from studio.models.media import MediaReference
from studio.observability import registry

UNUSED = "/api/v1/admin/media/unused"
OWNER = uuid4()
BLOB = b"RIFF0000WEBPfake"


@pytest.fixture
def database_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url("sqlite", tmp_path, monkeypatch)


class RecordingAudit:
    def __init__(self, fail: bool = False) -> None:
        self.events: list[tuple[str, dict]] = []
        self.fail = fail

    async def record_audit(self, event_type, *, actor_id, request_id, metadata) -> None:
        if self.fail:
            raise AuditUnavailable("down")
        self.events.append((event_type, metadata))


def use_audit(audit: RecordingAudit) -> RecordingAudit:
    app.dependency_overrides[get_audit] = lambda: audit
    return audit


def deletions(outcome: str) -> float:
    labels = {"outcome": outcome}
    return registry.get_sample_value("iris_studio_media_deletions_total", labels) or 0.0


async def add_asset(sessions, *, age_minutes: int = 0, alt: str | None = "Alt") -> UUID:
    async with sessions() as session, session.begin():
        asset = MediaAsset(
            alt_text=alt,
            variant_480=BLOB,
            variant_960=BLOB,
            variant_1600=BLOB,
            width=1600,
            height=900,
            uploaded_by_user_id=OWNER,
            created_at=datetime.now(UTC) - timedelta(minutes=age_minutes),
        )
        session.add(asset)
    return asset.id


async def reference(sessions, media_ids: list[UUID], kind="page", state="published") -> UUID:
    item_id = uuid4()
    async with sessions() as session, session.begin():
        await replace_media_references(session, kind, item_id, state, media_ids)
    return item_id


async def rows(sessions) -> set[tuple[UUID, str, UUID, str]]:
    async with sessions() as session:
        found = await session.scalars(select(MediaReference))
        return {(r.media_id, r.item_kind, r.item_id, r.item_state) for r in found}


def owner() -> dict[str, str]:
    return teacher_headers(OWNER, owner=True)


def test_saving_an_item_rewrites_only_its_reference_rows(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (_, sessions):
            first, second, third = [await add_asset(sessions) for _ in range(3)]
            page = await reference(sessions, [first, second], "page", "published")
            other = await reference(sessions, [first], "news", "draft")
            async with sessions() as session, session.begin():
                await replace_media_references(session, "page", page, "published", [second, third])
                await replace_media_references(session, "page", page, "published", [third, third])
            assert await rows(sessions) == {
                (third, "page", page, "published"),
                (first, "news", other, "draft"),
            }
            async with sessions() as session, session.begin():
                await replace_media_references(session, "page", page, "published", [])
            assert await rows(sessions) == {(first, "news", other, "draft")}

    asyncio.run(scenario())


def test_reference_rows_roll_back_with_the_callers_transaction(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (_, sessions):
            asset = await add_asset(sessions)
            with pytest.raises(RuntimeError):
                async with sessions() as session, session.begin():
                    await replace_media_references(session, "page", uuid4(), "draft", [asset])
                    raise RuntimeError("save failed")
            assert await rows(sessions) == set()

    asyncio.run(scenario())


def test_unused_list_is_owner_only_newest_first_with_details(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            old = await add_asset(sessions, age_minutes=30)
            new = await add_asset(sessions, age_minutes=1, alt=None)
            used = await add_asset(sessions, age_minutes=10)
            await reference(sessions, [used], "teacher_bio", "published")
            response = await client.get(UNUSED, headers=owner())
            assert response.status_code == 200, response.text
            body = response.json()
            assert [item["id"] for item in body["items"]] == [str(new), str(old)]
            assert body["page"] == {"nextCursor": None}
            item = body["items"][1]
            assert item["width"] == 1600 and item["height"] == 900
            assert item["sizeBytes"] == 3 * len(BLOB)
            assert item["createdAt"] and item["alt"]["fr"] == "Alt"
            for denied in (
                teacher_headers(uuid4()),
                student(uuid4()),
                teacher_headers(OWNER, owner=True, mfa=False),
            ):
                assert (await client.get(UNUSED, headers=denied)).status_code == 403
            assert (await client.get(UNUSED)).status_code in (401, 403)

    asyncio.run(scenario())


def test_hero_and_portrait_foreign_keys_count_as_use(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            hero = await add_asset(sessions)
            portrait = await add_asset(sessions)
            free = await add_asset(sessions)
            async with sessions() as session, session.begin():
                session.add(
                    StudioPresentation(
                        state="draft",
                        tagline="Yoga",
                        introduction="Intro",
                        hero_media_id=hero,
                        updated_by_user_id=OWNER,
                    )
                )
                session.add(TeacherProfile(teacher_user_id=uuid4(), photo_media_id=portrait))
            body = (await client.get(UNUSED, headers=owner())).json()
            assert [item["id"] for item in body["items"]] == [str(free)]
            audit = use_audit(RecordingAudit())
            response = await client.delete(f"/api/v1/admin/media/{hero}", headers=owner())
            assert response.status_code == 409
            assert response.json()["code"] == "media_in_use"
            assert response.json()["usageCount"] == 1
            assert audit.events == []

    asyncio.run(scenario())


def test_unused_list_pages_by_fifty(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            async with sessions() as session, session.begin():
                now = datetime.now(UTC)
                session.add_all(
                    MediaAsset(
                        alt_text="Alt",
                        variant_480=BLOB,
                        variant_960=BLOB,
                        variant_1600=BLOB,
                        width=10,
                        height=10,
                        uploaded_by_user_id=OWNER,
                        created_at=now - timedelta(seconds=n),
                    )
                    for n in range(53)
                )
            first = (await client.get(UNUSED, headers=owner())).json()
            assert len(first["items"]) == 50
            cursor = first["page"]["nextCursor"]
            assert cursor
            second = (await client.get(UNUSED, params={"cursor": cursor}, headers=owner())).json()
            assert len(second["items"]) == 3 and second["page"]["nextCursor"] is None
            ids = [i["id"] for i in first["items"] + second["items"]]
            assert len(set(ids)) == 53
            assert (
                await client.get(UNUSED, params={"limit": 51}, headers=owner())
            ).status_code == 422

    asyncio.run(scenario())


def test_deleting_a_used_image_gives_409_with_the_usage_count(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            audit = use_audit(RecordingAudit())
            asset = await add_asset(sessions)
            await reference(sessions, [asset], "page", "draft")
            await reference(sessions, [asset], "news", "published")
            before = deletions("in_use")
            response = await client.delete(f"/api/v1/admin/media/{asset}", headers=owner())
            assert response.status_code == 409, response.text
            assert response.json()["code"] == "media_in_use"
            assert response.json()["usageCount"] == 2
            assert deletions("in_use") == before + 1
            assert audit.events == []
            async with sessions() as session:
                assert await session.get(MediaAsset, asset) is not None

    asyncio.run(scenario())


def test_deleting_an_unused_image_gives_204_and_is_audited(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            audit = use_audit(RecordingAudit())
            asset = await add_asset(sessions)
            before = deletions("deleted")
            response = await client.delete(f"/api/v1/admin/media/{asset}", headers=owner())
            assert response.status_code == 204, response.text
            assert deletions("deleted") == before + 1
            assert audit.events == [("media.deleted", {"mediaId": str(asset)})]
            async with sessions() as session:
                assert await session.get(MediaAsset, asset) is None
            missing = await client.delete(f"/api/v1/admin/media/{uuid4()}", headers=owner())
            assert missing.status_code == 404

    asyncio.run(scenario())


def test_deletion_is_refused_for_everyone_but_an_owner_with_recent_mfa(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            audit = use_audit(RecordingAudit())
            asset = await add_asset(sessions)
            before = deletions("denied")
            attempts = (
                teacher_headers(uuid4()),
                student(uuid4()),
                teacher_headers(OWNER, owner=True, mfa=False),
            )
            for headers in attempts:
                response = await client.delete(f"/api/v1/admin/media/{asset}", headers=headers)
                assert response.status_code == 403
            assert (await client.delete(f"/api/v1/admin/media/{asset}")).status_code in (401, 403)
            assert deletions("denied") >= before + 2
            assert audit.events == []
            async with sessions() as session:
                assert await session.get(MediaAsset, asset) is not None

    asyncio.run(scenario())


def test_deletion_changes_nothing_when_the_audit_trail_is_down(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            use_audit(RecordingAudit(fail=True))
            asset = await add_asset(sessions)
            response = await client.delete(f"/api/v1/admin/media/{asset}", headers=owner())
            assert response.status_code == 503
            async with sessions() as session:
                assert await session.get(MediaAsset, asset) is not None

    asyncio.run(scenario())


@pytest.fixture
def postgres_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    if not os.environ.get("STUDIO_TEST_POSTGRES_URL"):
        pytest.skip("STUDIO_TEST_POSTGRES_URL is not set")
    yield from migrated_url("postgresql", tmp_path, monkeypatch)


def test_delete_racing_a_save_that_starts_using_the_image_fails_once(postgres_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(postgres_url) as (client, sessions):
            use_audit(RecordingAudit())
            asset = await add_asset(sessions)
            saving = sessions()
            await saving.begin()
            await replace_media_references(saving, "page", uuid4(), "draft", [asset])
            await saving.flush()  # the save holds a share lock on the asset, uncommitted
            deleting = asyncio.create_task(
                client.delete(f"/api/v1/admin/media/{asset}", headers=owner())
            )
            await asyncio.sleep(1)  # the delete counts no committed reference, then waits
            await saving.commit()
            await saving.close()
            response = await deleting
            assert response.status_code == 409, response.text
            assert response.json()["code"] == "media_in_use"
            assert response.json()["usageCount"] == 1

    asyncio.run(scenario())
