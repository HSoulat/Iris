"""The owner's location editor (feature 004, FR-029, T022): add, rename, deactivate,
reactivate, and reorder; locations are never deleted and names are unique ignoring case and
spacing.
"""

import asyncio
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from fixtures.booking_api import booking_api, migrated_url
from fixtures.planning import add_planning_class, teacher_headers
from sqlalchemy import select

from studio.events.outbox import OutboxEvent


@pytest.fixture
def database_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url("sqlite", tmp_path, monkeypatch)


def run(coroutine):
    asyncio.run(coroutine)


def test_owner_manages_locations(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            boss = uuid4()
            owner = teacher_headers(boss, owner=True)

            first = await client.post(
                "/api/v1/admin/locations", json={"name": " Salle 1 "}, headers=owner
            )
            assert first.status_code == 201
            assert first.json()["name"] == "Salle 1"
            assert first.json()["status"] == "active"
            second = await client.post(
                "/api/v1/admin/locations", json={"name": "Jardin"}, headers=owner
            )
            assert second.json()["position"] == 2

            taken = await client.post(
                "/api/v1/admin/locations", json={"name": "salle  1 "}, headers=owner
            )
            assert taken.status_code == 422
            assert (taken.json()["code"], taken.json()["field"]) == ("location.name_taken", "name")
            empty = await client.post(
                "/api/v1/admin/locations", json={"name": "   "}, headers=owner
            )
            assert (empty.json()["code"], empty.json()["field"]) == (
                "location.name_required",
                "name",
            )

            room, garden = first.json()["id"], second.json()["id"]
            class_id = await add_planning_class(
                sessions,
                teacher_id=boss,
                starts_at=datetime.now(UTC) + timedelta(days=3),
                location_id=UUID(room),
            )
            renamed = await client.patch(
                f"/api/v1/admin/locations/{room}", json={"name": "Grande salle"}, headers=owner
            )
            assert renamed.json()["name"] == "Grande salle"
            async with sessions() as session:
                changed = await session.scalars(
                    select(OutboxEvent).where(
                        OutboxEvent.event_type == "studio.booking.class_changed"
                    )
                )
                assert changed.all() == []

            off = await client.patch(
                f"/api/v1/admin/locations/{room}", json={"status": "inactive"}, headers=owner
            )
            assert off.json()["status"] == "inactive"
            # Still listed for teachers while an upcoming class uses it.
            listed = await client.get("/api/v1/locations", headers=owner)
            assert {item["id"] for item in listed.json()["items"]} == {room, garden}
            assert class_id

            order = await client.put(
                "/api/v1/admin/locations/order", json={"locationIds": [garden, room]}, headers=owner
            )
            assert order.status_code == 204
            every = await client.get("/api/v1/admin/locations", headers=owner)
            assert [item["id"] for item in every.json()["items"]] == [garden, room]
            partial = await client.put(
                "/api/v1/admin/locations/order", json={"locationIds": [garden]}, headers=owner
            )
            assert partial.status_code == 422

            on = await client.patch(
                f"/api/v1/admin/locations/{room}", json={"status": "active"}, headers=owner
            )
            assert on.json()["status"] == "active"
            missing = await client.patch(
                f"/api/v1/admin/locations/{uuid4()}", json={"status": "active"}, headers=owner
            )
            assert missing.status_code == 404

    run(scenario())
