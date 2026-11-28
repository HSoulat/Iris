"""Weekly class series at the studio API and database boundary (feature 004, US4, T067–T069).

Creation is atomic and idempotent; "this and following classes" changes and cancellations are
proposed first (affected dates, booked students, conflicts, overwritten custom classes) and
applied together on confirmation through the existing per-class rules.
"""

import asyncio
from collections.abc import Iterator
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

import pytest
from fixtures.booking_api import booking_api, migrated_url
from fixtures.planning import (
    add_location,
    add_planning_booking,
    add_planning_class,
    teacher_headers,
)
from sqlalchemy import func, select, update

from studio.events.outbox import OutboxEvent
from studio.models import (
    ClassCancellation,
    ClassSeries,
    ClassSession,
    SeriesChangeProposal,
    SettlementRequest,
)

PARIS = ZoneInfo("Europe/Paris")


@pytest.fixture(params=["sqlite", "postgresql"])
def planning_database_url(
    request: pytest.FixtureRequest, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> Iterator[str]:
    """SQLite always; PostgreSQL too when ``STUDIO_TEST_POSTGRES_URL`` is set."""
    yield from migrated_url(request.param, tmp_path, monkeypatch)


def run(coroutine):
    asyncio.run(coroutine)


def first_tuesday(weeks_ahead: int = 1) -> date:
    """A Tuesday at least ``weeks_ahead`` weeks from today in the studio time zone."""
    day = datetime.now(PARIS).date() + timedelta(weeks=weeks_ahead)
    return day + timedelta(days=(1 - day.weekday()) % 7)


def series_body(**overrides) -> dict:
    return {
        "title": "Flow du mardi",
        "firstDate": first_tuesday().isoformat(),
        "startTime": "18:00",
        "durationMinutes": 60,
        "count": 10,
        "capacity": 12,
        "priceMinor": 1500,
        **overrides,
    }


def local_time(value: str) -> str:
    return datetime.fromisoformat(value).astimezone(PARIS).strftime("%H:%M")


async def create_series(client, user: UUID, *, owner: bool = True, **overrides) -> dict:
    response = await client.post(
        "/api/v1/class-series",
        json=series_body(**overrides),
        headers=teacher_headers(user, owner=owner, key=uuid4().hex),
    )
    assert response.status_code == 201, response.text
    return response.json()


async def get_class(client, user: UUID, class_id: str, *, owner: bool = True) -> dict:
    response = await client.get(
        f"/api/v1/admin/classes/{class_id}", headers=teacher_headers(user, owner=owner)
    )
    assert response.status_code == 200, response.text
    return response.json()


async def count_rows(sessions, model) -> int:
    async with sessions() as session:
        return await session.scalar(select(func.count()).select_from(model))


async def events(sessions, event_type: str) -> list[OutboxEvent]:
    async with sessions() as session:
        rows = await session.scalars(
            select(OutboxEvent).where(OutboxEvent.event_type == event_type)
        )
        return list(rows.all())


# T067: creation.


def test_preview_lists_dates_problems_and_conflicts_without_creating(
    planning_database_url: str,
) -> None:
    async def scenario() -> None:
        async with booking_api(planning_database_url) as (client, sessions):
            boss = uuid4()
            third = datetime.combine(
                first_tuesday() + timedelta(weeks=2), datetime.min.time(), PARIS
            ).replace(hour=18, minute=30)
            busy = await add_planning_class(
                sessions, teacher_id=boss, starts_at=third.astimezone(UTC), title="Atelier"
            )

            response = await client.post(
                "/api/v1/class-series/preview",
                json=series_body(),
                headers=teacher_headers(boss, owner=True),
            )

            assert response.status_code == 200, response.text
            preview = response.json()
            assert preview["timezone"] == "Europe/Paris"
            assert [item["position"] for item in preview["items"]] == list(range(1, 11))
            assert {local_time(item["startsAt"]) for item in preview["items"]} == {"18:00"}
            assert all(item["problems"] == [] for item in preview["items"])
            conflicts = {item["position"]: item["conflicts"] for item in preview["items"]}
            assert [c["classId"] for c in conflicts[3]] == [str(busy)]
            assert conflicts[3][0]["reasons"] == ["teacher"]
            assert all(not conflicts[p] for p in conflicts if p != 3)
            assert await count_rows(sessions, ClassSession) == 1
            assert await count_rows(sessions, ClassSeries) == 0

    run(scenario())


def test_create_makes_ten_linked_classes_with_events_and_replays_by_key(
    planning_database_url: str,
) -> None:
    async def scenario() -> None:
        async with booking_api(planning_database_url) as (client, sessions):
            boss = uuid4()
            key = uuid4().hex
            request = {
                "json": series_body(),
                "headers": teacher_headers(boss, owner=True, key=key),
            }

            created = await client.post("/api/v1/class-series", **request)

            assert created.status_code == 201, created.text
            body = created.json()
            series = body["series"]
            assert series["classCount"] == 10
            assert series["weekday"] == 2
            assert series["startTime"] == "18:00"
            assert series["durationMinutes"] == 60
            assert series["timezone"] == "Europe/Paris"
            classes = body["classes"]
            assert [item["seriesPosition"] for item in classes] == list(range(1, 11))
            assert {item["seriesId"] for item in classes} == {series["id"]}
            assert {item["seriesSize"] for item in classes} == {10}
            assert not any(item["seriesCustomized"] for item in classes)
            assert {item["priceMinor"] for item in classes} == {1500}
            created_events = await events(sessions, "studio.class.created")
            assert len(created_events) == 10
            assert {event.data["seriesId"] for event in created_events} == {series["id"]}

            replay = await client.post("/api/v1/class-series", **request)
            assert replay.status_code == 201
            assert replay.json()["series"]["id"] == series["id"]
            assert [item["id"] for item in replay.json()["classes"]] == [
                item["id"] for item in classes
            ]
            assert await count_rows(sessions, ClassSession) == 10
            assert len(await events(sessions, "studio.class.created")) == 10

    run(scenario())


def test_one_past_date_refuses_the_whole_series(planning_database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(planning_database_url) as (client, sessions):
            boss = uuid4()
            response = await client.post(
                "/api/v1/class-series",
                # Three days ago, so only the first weekly date is past at any hour.
                json=series_body(
                    firstDate=(datetime.now(PARIS).date() - timedelta(days=3)).isoformat(),
                    count=3,
                ),
                headers=teacher_headers(boss, owner=True, key=uuid4().hex),
            )

            assert response.status_code == 422
            problem = response.json()
            assert problem["code"] == "class.start_in_past"
            assert [item["position"] for item in problem["items"]] == [1]
            assert await count_rows(sessions, ClassSession) == 0
            assert await count_rows(sessions, ClassSeries) == 0

            out_of_range = await client.post(
                "/api/v1/class-series",
                json=series_body(count=53),
                headers=teacher_headers(boss, owner=True, key=uuid4().hex),
            )
            assert out_of_range.status_code == 422
            assert out_of_range.json()["code"] == "series.count_out_of_range"
            assert out_of_range.json()["field"] == "count"

    run(scenario())


def test_a_professor_cannot_create_a_series_for_another_teacher(
    planning_database_url: str,
) -> None:
    async def scenario() -> None:
        async with booking_api(planning_database_url) as (client, sessions):
            prof = uuid4()
            for path in ("/api/v1/class-series/preview", "/api/v1/class-series"):
                response = await client.post(
                    path,
                    json=series_body(teacherId=str(uuid4())),
                    headers=teacher_headers(prof, key=uuid4().hex),
                )
                assert response.status_code == 403, path
                assert response.json()["code"] == "class.teacher_not_allowed"
            assert await count_rows(sessions, ClassSession) == 0

            own = await create_series(client, prof, owner=False, count=2)
            assert len(own["classes"]) == 2

    run(scenario())


# T068: changes.


def test_this_class_only_edit_marks_the_class_customized(planning_database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(planning_database_url) as (client, sessions):
            boss = uuid4()
            classes = (await create_series(client, boss, count=3))["classes"]

            edited = await client.patch(
                f"/api/v1/classes/{classes[1]['id']}",
                json={"title": "Flow spécial"},
                headers={**teacher_headers(boss, owner=True), "If-Match": '"1"'},
            )

            assert edited.status_code == 200, edited.text
            assert edited.json()["seriesCustomized"] is True
            others = [await get_class(client, boss, classes[i]["id"]) for i in (0, 2)]
            assert [item["seriesCustomized"] for item in others] == [False, False]

    run(scenario())


def test_change_from_class_four_is_reviewed_then_applied_to_four_to_ten(
    planning_database_url: str,
) -> None:
    async def scenario() -> None:
        async with booking_api(planning_database_url) as (client, sessions):
            boss, other = uuid4(), uuid4()
            room = await add_location(sessions, "Salle 1")
            created = await create_series(client, boss)
            series_id = created["series"]["id"]
            classes = created["classes"]
            await add_planning_booking(sessions, UUID(classes[4]["id"]))
            customized = await client.patch(
                f"/api/v1/classes/{classes[5]['id']}",
                json={"capacity": 8},
                headers={**teacher_headers(boss, owner=True), "If-Match": '"1"'},
            )
            assert customized.status_code == 200
            busy = await add_planning_class(
                sessions,
                teacher_id=other,
                starts_at=datetime.fromisoformat(classes[6]["startsAt"]),
                location_id=room,
            )
            fourth = await get_class(client, boss, classes[3]["id"])

            proposed = await client.post(
                f"/api/v1/class-series/{series_id}/change-proposals",
                json={
                    "fromClassId": fourth["id"],
                    "fromClassVersion": fourth["version"],
                    "changes": {"locationId": str(room)},
                },
                headers=teacher_headers(boss, owner=True),
            )

            assert proposed.status_code == 201, proposed.text
            proposal = proposed.json()
            assert proposal["kind"] == "change"
            assert proposal["status"] == "pending_confirmation"
            items = {item["position"]: item for item in proposal["items"]}
            assert sorted(items) == list(range(4, 11))
            assert items[5]["bookedCount"] == 1
            assert proposal["affectedBookingCount"] == 1
            assert items[6]["customized"] is True
            assert proposal["overwritesCustomizedCount"] == 1
            assert [c["classId"] for c in items[7]["conflicts"]] == [str(busy)]
            assert items[7]["conflicts"][0]["reasons"] == ["location"]
            assert (await get_class(client, boss, fourth["id"]))["locationId"] is None

            confirm_path = (
                f"/api/v1/class-series/{series_id}/change-proposals/{proposal['id']}/confirm"
            )
            confirmed = await client.post(confirm_path, headers=teacher_headers(boss, owner=True))

            assert confirmed.status_code == 200, confirmed.text
            assert confirmed.json()["status"] == "confirmed"
            after = [await get_class(client, boss, item["id"]) for item in classes]
            assert [item["locationId"] for item in after] == [None] * 3 + [str(room)] * 7
            assert after[5]["seriesCustomized"] is False
            assert after[5]["capacity"] == 8  # Only the proposed fields are applied.
            updated = await events(sessions, "studio.class.updated")
            location_updates = [
                e for e in updated if (e.data or {}).get("changeCategories") == ["location"]
            ]
            assert len(location_updates) == 7
            assert len(await events(sessions, "studio.booking.class_changed")) == 1

            again = await client.post(confirm_path, headers=teacher_headers(boss, owner=True))
            assert again.status_code == 200
            assert again.json()["status"] == "confirmed"
            assert len(await events(sessions, "studio.class.updated")) == len(updated)

    run(scenario())


def test_a_class_changed_after_the_proposal_rejects_the_whole_confirmation(
    planning_database_url: str,
) -> None:
    async def scenario() -> None:
        async with booking_api(planning_database_url) as (client, sessions):
            boss = uuid4()
            created = await create_series(client, boss, count=5)
            series_id, classes = created["series"]["id"], created["classes"]
            proposed = await client.post(
                f"/api/v1/class-series/{series_id}/change-proposals",
                json={
                    "fromClassId": classes[1]["id"],
                    "fromClassVersion": 1,
                    "changes": {"title": "Flow doux"},
                },
                headers=teacher_headers(boss, owner=True),
            )
            assert proposed.status_code == 201
            meanwhile = await client.patch(
                f"/api/v1/classes/{classes[3]['id']}",
                json={"capacity": 20},
                headers={**teacher_headers(boss, owner=True), "If-Match": '"1"'},
            )
            assert meanwhile.status_code == 200

            confirmed = await client.post(
                f"/api/v1/class-series/{series_id}/change-proposals/"
                f"{proposed.json()['id']}/confirm",
                headers=teacher_headers(boss, owner=True),
            )

            assert confirmed.status_code == 412
            assert confirmed.json()["code"] == "series.changed_since_proposal"
            assert [item["position"] for item in confirmed.json()["items"]] == [4]
            titles = [(await get_class(client, boss, c["id"]))["title"]["fr"] for c in classes]
            assert titles == ["Flow du mardi"] * 5
            async with sessions() as session:
                stored = await session.get(SeriesChangeProposal, UUID(proposed.json()["id"]))
                assert stored.status == "rejected"

    run(scenario())


def test_a_start_time_change_splits_the_series(planning_database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(planning_database_url) as (client, sessions):
            boss = uuid4()
            created = await create_series(client, boss)
            series_id, classes = created["series"]["id"], created["classes"]

            proposed = await client.post(
                f"/api/v1/class-series/{series_id}/change-proposals",
                json={
                    "fromClassId": classes[3]["id"],
                    "fromClassVersion": 1,
                    "changes": {"startTime": "19:00"},
                },
                headers=teacher_headers(boss, owner=True),
            )
            assert proposed.status_code == 201, proposed.text
            assert {local_time(item["startsAt"]) for item in proposed.json()["items"]} == {"19:00"}
            confirmed = await client.post(
                f"/api/v1/class-series/{series_id}/change-proposals/"
                f"{proposed.json()['id']}/confirm",
                headers=teacher_headers(boss, owner=True),
            )

            assert confirmed.status_code == 200, confirmed.text
            new_series_id = confirmed.json()["newSeriesId"]
            assert new_series_id and new_series_id != series_id
            after = [await get_class(client, boss, item["id"]) for item in classes]
            assert [item["seriesId"] for item in after] == [series_id] * 3 + [new_series_id] * 7
            assert [item["seriesPosition"] for item in after] == [1, 2, 3, *range(1, 8)]
            assert [item["seriesSize"] for item in after] == [3] * 3 + [7] * 7
            assert [local_time(item["startsAt"]) for item in after] == ["18:00"] * 3 + ["19:00"] * 7
            async with sessions() as session:
                split = await session.get(ClassSeries, UUID(new_series_id))
                assert split.split_from_series_id == UUID(series_id)
                assert split.local_start_time.strftime("%H:%M") == "19:00"
                assert split.weekday == 2

    run(scenario())


def test_cancelled_archived_and_started_classes_are_never_changed(
    planning_database_url: str,
) -> None:
    async def scenario() -> None:
        async with booking_api(planning_database_url) as (client, sessions):
            boss = uuid4()
            created = await create_series(client, boss, count=6)
            series_id, classes = created["series"]["id"], created["classes"]
            ids = [UUID(item["id"]) for item in classes]
            now = datetime.now(UTC)
            async with sessions() as session, session.begin():
                await session.execute(
                    update(ClassSession).where(ClassSession.id == ids[3]).values(status="cancelled")
                )
                await session.execute(
                    update(ClassSession).where(ClassSession.id == ids[4]).values(status="archived")
                )
                await session.execute(
                    update(ClassSession)
                    .where(ClassSession.id == ids[5])
                    .values(starts_at=now - timedelta(minutes=10), ends_at=now + timedelta(hours=1))
                )

            proposed = await client.post(
                f"/api/v1/class-series/{series_id}/change-proposals",
                json={
                    "fromClassId": classes[1]["id"],
                    "fromClassVersion": 1,
                    "changes": {"title": "Flow doux"},
                },
                headers=teacher_headers(boss, owner=True),
            )
            assert proposed.status_code == 201, proposed.text
            assert [item["position"] for item in proposed.json()["items"]] == [2, 3]
            await client.post(
                f"/api/v1/class-series/{series_id}/change-proposals/"
                f"{proposed.json()['id']}/confirm",
                headers=teacher_headers(boss, owner=True),
            )
            titles = [(await get_class(client, boss, str(i)))["title"]["fr"] for i in ids]
            assert titles == ["Flow du mardi", "Flow doux", "Flow doux"] + ["Flow du mardi"] * 3

    run(scenario())


# T069: cancellation.


def test_cancel_from_class_eight_uses_the_cancellation_flow_once(
    planning_database_url: str,
) -> None:
    async def scenario() -> None:
        async with booking_api(planning_database_url) as (client, sessions):
            boss = uuid4()
            created = await create_series(client, boss)
            series_id, classes = created["series"]["id"], created["classes"]
            await add_planning_booking(sessions, UUID(classes[7]["id"]), settlement="payment")
            await add_planning_booking(sessions, UUID(classes[8]["id"]), settlement="pass")
            key = uuid4().hex
            body = {
                "fromClassId": classes[7]["id"],
                "fromClassVersion": 1,
                "reason": "Travaux dans la salle",
                "acknowledgeAffectedStudents": True,
            }
            path = f"/api/v1/class-series/{series_id}/cancel"

            unacknowledged = await client.post(
                path,
                json={**body, "acknowledgeAffectedStudents": False},
                headers=teacher_headers(boss, owner=True, key=key),
            )
            assert unacknowledged.status_code == 422

            proposed = await client.post(
                path, json=body, headers=teacher_headers(boss, owner=True, key=key)
            )

            assert proposed.status_code == 201, proposed.text
            proposal = proposed.json()
            assert proposal["kind"] == "cancel"
            assert [item["position"] for item in proposal["items"]] == [8, 9, 10]
            assert [item["bookedCount"] for item in proposal["items"]] == [1, 1, 0]
            assert await count_rows(sessions, ClassCancellation) == 0

            confirm_path = (
                f"/api/v1/class-series/{series_id}/change-proposals/{proposal['id']}/confirm"
            )
            confirmed = await client.post(confirm_path, headers=teacher_headers(boss, owner=True))

            assert confirmed.status_code == 200, confirmed.text
            statuses = [(await get_class(client, boss, c["id"]))["status"] for c in classes]
            assert statuses == ["scheduled"] * 7 + ["cancelled"] * 3
            async with sessions() as session:
                cancellations = (await session.scalars(select(ClassCancellation))).all()
                assert {c.idempotency_key for c in cancellations} == {
                    f"{key}:{c['id']}" for c in classes[7:]
                }
                compensations = sorted(
                    (await session.scalars(select(SettlementRequest.compensation))).all()
                )
                assert compensations == ["refund_payment", "restore_pass_session"]

            replayed = await client.post(
                path, json=body, headers=teacher_headers(boss, owner=True, key=key)
            )
            assert replayed.status_code == 201
            assert replayed.json()["id"] == proposal["id"]
            again = await client.post(confirm_path, headers=teacher_headers(boss, owner=True))
            assert again.status_code == 200
            assert await count_rows(sessions, ClassCancellation) == 3
            assert await count_rows(sessions, SettlementRequest) == 2

    run(scenario())
