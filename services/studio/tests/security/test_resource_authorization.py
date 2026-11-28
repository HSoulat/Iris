"""RBAC denial matrix for studio resources (contracts/rbac.md minimum test matrix)."""

import asyncio
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import uuid4

import pytest
from fixtures.booking_api import add_class, booking_api, headers, key, migrated_url
from fixtures.planning import add_location, add_planning_class, teacher_headers

from studio.models import Location


@pytest.fixture
def database_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url("sqlite", tmp_path, monkeypatch)


def run(coroutine):
    asyncio.run(coroutine)


def test_professor_is_limited_to_assigned_classes(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            prof_a, prof_b, owner = uuid4(), uuid4(), uuid4()
            class_b = await add_class(sessions, teacher_id=prof_b)

            for path in (f"/api/v1/classes/{class_b}/roster",):
                assert (
                    await client.get(path, headers=headers(prof_a, roles="professor"))
                ).status_code == 403
                assert (
                    await client.get(path, headers=headers(prof_b, roles="professor"))
                ).status_code == 200
                assert (
                    await client.get(path, headers=headers(owner, roles="owner"))
                ).status_code == 200

            attendance = await client.put(
                f"/api/v1/classes/{class_b}/attendance",
                json={"records": [{"bookingId": str(uuid4()), "status": "attended"}]},
                headers=headers(prof_a, roles="professor"),
            )
            assert attendance.status_code == 403

            change = await client.patch(
                f"/api/v1/classes/{class_b}",
                json={"title": "Taken over"},
                headers={**headers(prof_a, roles="professor"), "If-Match": '"1"'},
            )
            assert change.status_code == 403
            cancel = await client.post(
                f"/api/v1/classes/{class_b}/cancel",
                json={"acknowledgeAffectedStudents": True, "reason": "x"},
                headers=headers(prof_a, key(), roles="professor"),
            )
            assert cancel.status_code == 403

            window = {"from": "2000-01-01T00:00:00Z", "to": "2100-01-01T00:00:00Z"}
            listing = await client.get(
                "/api/v1/admin/classes", params=window, headers=headers(prof_a, roles="professor")
            )
            assert listing.status_code == 200
            assert listing.json()["items"] == []
            owner_listing = await client.get(
                "/api/v1/admin/classes", params=window, headers=headers(owner, roles="owner")
            )
            assert [item["id"] for item in owner_listing.json()["items"]] == [str(class_b)]

    run(scenario())


def test_professor_cannot_schedule_for_or_reassign_to_someone_else(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            prof_a, prof_b = uuid4(), uuid4()
            body = {
                "title": "Flow",
                "teacherId": str(prof_b),
                "startsAt": "2099-01-01T10:00:00Z",
                "endsAt": "2099-01-01T11:00:00Z",
                "capacity": 10,
            }
            other = await client.post(
                "/api/v1/classes", json=body, headers=headers(prof_a, roles="professor")
            )
            assert other.status_code == 403
            own = await client.post(
                "/api/v1/classes",
                json={**body, "teacherId": str(prof_a)},
                headers=headers(prof_a, roles="professor"),
            )
            assert own.status_code == 201
            reassign = await client.patch(
                f"/api/v1/classes/{own.json()['id']}",
                json={"teacherId": str(prof_b)},
                headers={**headers(prof_a, roles="professor"), "If-Match": '"1"'},
            )
            assert reassign.status_code == 403

    run(scenario())


def test_content_authorship_and_owner_oversight(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, _sessions):
            prof_a, prof_b, owner = uuid4(), uuid4(), uuid4()
            post = await client.post(
                "/api/v1/admin/news",
                json={"title": "Hello", "body": "<p>x</p>", "status": "published"},
                headers=headers(prof_b, roles="professor"),
            )
            assert post.status_code == 201
            news_id = post.json()["id"]
            edit = {"status": "draft"}
            denied = await client.patch(
                f"/api/v1/admin/news/{news_id}",
                json=edit,
                headers={**headers(prof_a, roles="professor"), "If-Match": '"1"'},
            )
            assert denied.status_code == 403
            hidden = await client.get(
                "/api/v1/admin/news", headers=headers(prof_a, roles="professor")
            )
            assert hidden.json()["items"] == []
            stale = await client.patch(
                f"/api/v1/admin/news/{news_id}",
                json=edit,
                headers={**headers(owner, roles="owner"), "If-Match": '"7"'},
            )
            assert stale.status_code == 412
            unpublished = await client.patch(
                f"/api/v1/admin/news/{news_id}",
                json=edit,
                headers={**headers(owner, roles="owner"), "If-Match": '"1"'},
            )
            assert unpublished.status_code == 200
            assert unpublished.json()["status"] == "draft"
            public = await client.get("/api/v1/news")
            assert public.json()["items"] == []

    run(scenario())


def test_students_anonymous_and_no_mfa_are_denied_admin_routes(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            owner, student = uuid4(), uuid4()
            class_id = await add_class(sessions, teacher_id=owner, starts_in=timedelta(days=2))
            paths = [
                ("get", f"/api/v1/classes/{class_id}/roster"),
                ("get", "/api/v1/admin/classes?from=2000-01-01T00:00:00Z&to=2100-01-01T00:00:00Z"),
                ("get", "/api/v1/admin/pages"),
                ("get", "/api/v1/admin/studio"),
            ]
            for method, path in paths:
                assert (await client.request(method, path)).status_code == 401
                assert (
                    await client.request(method, path, headers=headers(student))
                ).status_code == 403
                no_mfa = {**headers(owner, roles="owner"), "X-Test-No-MFA": "1"}
                if path != "/api/v1/admin/studio":  # settings read needs only a teacher role
                    assert (await client.request(method, path, headers=no_mfa)).status_code == 403
            settings = await client.patch(
                "/api/v1/admin/studio",
                json={"name": "New"},
                headers=headers(uuid4(), roles="professor"),
            )
            assert settings.status_code == 403
            owner_settings = await client.patch(
                "/api/v1/admin/studio",
                json={"name": "Iris Studio"},
                headers=headers(owner, roles="owner"),
            )
            assert owner_settings.status_code == 200

    run(scenario())


def test_roster_exposes_only_name_email_and_statuses(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            teacher, student = uuid4(), uuid4()
            class_id = await add_class(sessions, teacher_id=teacher, price_minor=1200)
            await client.post(
                f"/api/v1/classes/{class_id}/bookings", headers=headers(student, key())
            )
            roster = await client.get(
                f"/api/v1/classes/{class_id}/roster", headers=headers(teacher, roles="professor")
            )
            attendee = roster.json()["attendees"][0]
            assert set(attendee) == {
                "bookingId",
                "studentId",
                "name",
                "email",
                "deletedStudent",
                "bookingStatus",
                "paymentStatus",
                "attendanceStatus",
            }
            assert attendee["paymentStatus"] == "pending"

    run(scenario())


# Feature 004 (T021): a professor may learn that a room is busy, not whose class it is.
def test_conflict_details_are_withheld_for_other_teachers_classes(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            boss, prof, other = uuid4(), uuid4(), uuid4()
            room = await add_location(sessions, "Salle 1")
            start = (datetime.now(UTC) + timedelta(days=4)).replace(microsecond=0)
            mine = await add_planning_class(
                sessions, teacher_id=prof, starts_at=start, title="Mine"
            )
            theirs = await add_planning_class(
                sessions, teacher_id=other, starts_at=start, location_id=room, title="Theirs"
            )
            body = {
                "intervals": [
                    {
                        "startsAt": start.isoformat(),
                        "endsAt": (start + timedelta(hours=1)).isoformat(),
                    }
                ],
                "teacherId": str(prof),
                "locationId": str(room),
            }
            seen = await client.post(
                "/api/v1/admin/classes/conflicts", json=body, headers=teacher_headers(prof)
            )
            assert seen.status_code == 200
            by_reason = {tuple(c["reasons"]): c for c in seen.json()["items"][0]["conflicts"]}
            own = by_reason[("teacher",)]
            assert own["classId"] == str(mine)
            assert own["title"]["fr"] == "Mine"
            assert own["teacherName"]
            hidden = by_reason[("location",)]
            assert hidden["classId"] is None
            assert hidden["title"] is None
            assert hidden["teacherName"] is None
            assert hidden["locationName"] == "Salle 1"
            assert hidden["startsAt"] and hidden["endsAt"]

            full = await client.post(
                "/api/v1/admin/classes/conflicts",
                json=body,
                headers=teacher_headers(boss, owner=True),
            )
            ids = {c["classId"] for c in full.json()["items"][0]["conflicts"]}
            assert ids == {str(mine), str(theirs)}
            assert all(c["title"] for c in full.json()["items"][0]["conflicts"])

            # A professor may only check their own schedule.
            foreign = await client.post(
                "/api/v1/admin/classes/conflicts",
                json={**body, "teacherId": str(other)},
                headers=teacher_headers(prof),
            )
            assert foreign.status_code == 403

    run(scenario())


# Feature 004 (T023): only the owner, with a recent multi-factor sign-in, edits locations.
def test_location_writes_are_owner_only_with_recent_mfa(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            boss, prof = uuid4(), uuid4()
            room = await add_location(sessions, "Salle 1")
            writes = [
                ("get", "/api/v1/admin/locations", None),
                ("post", "/api/v1/admin/locations", {"name": "Jardin"}),
                ("patch", f"/api/v1/admin/locations/{room}", {"name": "Salle 2"}),
                ("put", "/api/v1/admin/locations/order", {"locationIds": [str(room)]}),
                ("delete", f"/api/v1/admin/locations/{room}", None),
            ]
            for method, path, body in writes:
                for denied in (teacher_headers(prof), teacher_headers(boss, owner=True, mfa=False)):
                    response = await client.request(method, path, json=body, headers=denied)
                    assert response.status_code == 403, (method, path)
            assert (await client.get("/api/v1/locations")).status_code == 401
            assert (await client.delete(f"/api/v1/admin/locations/{room}")).status_code == 401
            assert (
                await client.delete(f"/api/v1/admin/locations/{room}", headers=headers(uuid4()))
            ).status_code == 403
            async with sessions() as session:
                assert await session.get(Location, room) is not None  # SC-007
            assert (
                await client.get("/api/v1/locations", headers=headers(uuid4()))
            ).status_code == 403
            assert (
                await client.get("/api/v1/locations", headers=teacher_headers(prof))
            ).status_code == 200

    run(scenario())


# Feature 004 (T042): a professor's Planning only ever holds their own classes.
def test_professor_planning_list_is_limited_to_their_classes(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            prof, other = uuid4(), uuid4()
            start = (datetime.now(UTC) + timedelta(days=3)).replace(microsecond=0)
            window = {"from": start.isoformat(), "to": (start + timedelta(days=7)).isoformat()}
            mine = await add_planning_class(
                sessions, teacher_id=prof, starts_at=start + timedelta(hours=1)
            )
            for hour in range(3):
                await add_planning_class(
                    sessions, teacher_id=other, starts_at=start + timedelta(hours=hour)
                )

            async def page(params: dict, who=None) -> dict:
                response = await client.get(
                    "/api/v1/admin/classes",
                    params={**window, **params},
                    headers=who or teacher_headers(prof),
                )
                assert response.status_code == 200
                return response.json()

            everything = await page({"mine": "false"})
            assert [item["id"] for item in everything["items"]] == [str(mine)]
            assert (await page({"teacher": str(other)}))["items"] == []
            # A cursor crafted to start before every class still applies the teacher filter.
            from studio.api.public_catalog import _encode_cursor

            forged = _encode_cursor((start - timedelta(days=1)).isoformat(), str(uuid4()))
            assert [
                item["id"] for item in (await page({"cursor": forged, "limit": "1"}))["items"]
            ] == [str(mine)]
            stale = await client.get(
                "/api/v1/admin/classes",
                params=window,
                headers=teacher_headers(prof, mfa=False),
            )
            assert stale.status_code == 403

    run(scenario())


# Feature 004 (T070): series operations need every class in scope and a recent sign-in.
def test_series_operations_require_every_class_in_scope(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            boss, prof, other = uuid4(), uuid4(), uuid4()
            day = datetime.now(UTC).date() + timedelta(days=8)
            body = {
                "title": "Flow",
                "firstDate": day.isoformat(),
                "startTime": "18:00",
                "durationMinutes": 60,
                "count": 4,
                "capacity": 10,
            }
            mine = await client.post(
                "/api/v1/class-series", json=body, headers=teacher_headers(prof, key=key())
            )
            assert mine.status_code == 201, mine.text
            series_id = mine.json()["series"]["id"]
            classes = mine.json()["classes"]
            reassigned = await client.patch(
                f"/api/v1/classes/{classes[2]['id']}",
                json={"teacherId": str(other)},
                headers={**teacher_headers(boss, owner=True), "If-Match": '"1"'},
            )
            assert reassigned.status_code == 200, reassigned.text

            change = {
                "fromClassId": classes[1]["id"],
                "fromClassVersion": 1,
                "changes": {"title": "Changed"},
            }
            denied = await client.post(
                f"/api/v1/class-series/{series_id}/change-proposals",
                json=change,
                headers=teacher_headers(prof),
            )
            assert denied.status_code == 403
            assert denied.json()["code"] == "series.scope_not_allowed"
            cancel = await client.post(
                f"/api/v1/class-series/{series_id}/cancel",
                json={
                    "fromClassId": classes[1]["id"],
                    "fromClassVersion": 1,
                    "reason": "Absent",
                    "acknowledgeAffectedStudents": True,
                },
                headers=teacher_headers(prof, key=key()),
            )
            assert cancel.status_code == 403
            assert cancel.json()["code"] == "series.scope_not_allowed"
            # From the last class, the scope is the professor's own class only.
            own_scope = await client.post(
                f"/api/v1/class-series/{series_id}/change-proposals",
                json={**change, "fromClassId": classes[3]["id"]},
                headers=teacher_headers(prof),
            )
            assert own_scope.status_code == 201, own_scope.text
            assert len(own_scope.json()["items"]) == 1
            titles = {
                (
                    await client.get(
                        f"/api/v1/admin/classes/{c['id']}",
                        headers=teacher_headers(boss, owner=True),
                    )
                ).json()["title"]["fr"]
                for c in classes
            }
            assert titles == {"Flow"}

            # The owner's proposal over another teacher's classes is not the professor's.
            theirs = await client.post(
                "/api/v1/class-series",
                json={**body, "teacherId": str(other)},
                headers=teacher_headers(boss, owner=True, key=key()),
            )
            theirs_id = theirs.json()["series"]["id"]
            proposed = await client.post(
                f"/api/v1/class-series/{theirs_id}/change-proposals",
                json={**change, "fromClassId": theirs.json()["classes"][0]["id"]},
                headers=teacher_headers(boss, owner=True),
            )
            assert proposed.status_code == 201
            confirm_path = (
                f"/api/v1/class-series/{theirs_id}/change-proposals/{proposed.json()['id']}/confirm"
            )
            stolen = await client.post(confirm_path, headers=teacher_headers(prof))
            assert stolen.status_code == 403
            assert stolen.json()["code"] == "series.scope_not_allowed"

            # An expired multi-factor sign-in is refused everywhere, even for the owner.
            stale = teacher_headers(boss, owner=True, mfa=False, key=key())
            for path, payload in (
                ("/api/v1/class-series/preview", body),
                ("/api/v1/class-series", body),
                (f"/api/v1/class-series/{theirs_id}/change-proposals", change),
                (confirm_path, None),
            ):
                response = await client.post(path, json=payload, headers=stale)
                assert response.status_code == 403, path
            assert (
                await client.post(confirm_path, headers=teacher_headers(boss, owner=True))
            ).json()["status"] == "confirmed"

    run(scenario())


def test_professor_stats_and_attention_cover_only_own_classes(database_url: str) -> None:
    from fixtures.booking_api import STUDIO_ID  # noqa: F401

    from studio.models import ClassCancellation, ClassChangeProposal, SettlementRequest

    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            prof_a, prof_b, owner = uuid4(), uuid4(), uuid4()
            class_a = await add_class(sessions, teacher_id=prof_a, starts_in=timedelta(hours=1))
            class_b = await add_class(sessions, teacher_id=prof_b, starts_in=timedelta(hours=1))
            async with sessions() as session, session.begin():
                for class_id in (class_a, class_b):
                    session.add(
                        ClassCancellation(
                            class_session_id=class_id,
                            initiated_by_user_id=owner,
                            reason="x",
                            status="failed",
                            idempotency_key=key(),
                        )
                    )
                session.add(
                    ClassChangeProposal(
                        class_session_id=class_b,
                        changes={},
                        base_version=1,
                        affected_booking_count=0,
                        proposed_by_user_id=owner,
                    )
                )
                session.add(
                    SettlementRequest(
                        booking_id=uuid4(),
                        reason="class_cancellation",
                        compensation="restore_pass_session",
                        idempotency_key=key(),
                        status="failed",
                    )
                )
            today = datetime.now(UTC).date()
            period = {
                "fromDate": str(today - timedelta(days=1)),
                "toDate": str(today + timedelta(days=2)),
            }

            async def attention(user, roles):
                response = await client.get(
                    "/api/v1/admin/attention/studio", headers=headers(user, roles=roles)
                )
                assert response.status_code == 200
                return {entry["kind"]: entry["count"] for entry in response.json()["items"]}

            assert await attention(prof_a, "professor") == {"class_cancellation_failed": 1}
            assert await attention(prof_b, "professor") == {
                "class_cancellation_failed": 1,
                "change_confirmation_pending": 1,
            }
            assert await attention(uuid4(), "professor") == {}
            owner_items = await attention(owner, "owner")
            assert owner_items["class_cancellation_failed"] == 2
            assert owner_items["pass_restoration_failed"] == 1

            async def stats(user, roles):
                response = await client.get(
                    "/api/v1/admin/stats", params=period, headers=headers(user, roles=roles)
                )
                assert response.status_code == 200
                return response.json()

            for user in (prof_a, prof_b):
                assert await stats(user, "professor") is not None
            # Bookings are counted per class: put one booking on class_b only.
            from studio.models import Booking

            async with sessions() as session, session.begin():
                session.add(
                    Booking(
                        class_session_id=class_b,
                        student_user_id=uuid4(),
                        status="confirmed",
                        price_minor=0,
                        currency="EUR",
                        idempotency_key=key(),
                    )
                )
            assert (await stats(prof_a, "professor"))["bookings"] == 0
            assert (await stats(prof_b, "professor"))["bookings"] == 1
            assert (await stats(owner, "owner"))["bookings"] == 1
            assert (await stats(uuid4(), "professor"))["bookings"] == 0

    run(scenario())


def test_professor_edits_only_own_teacher_profile(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, _sessions):
            prof_a, prof_b = uuid4(), uuid4()
            body = {"bio": "Bio"}
            other = await client.put(
                f"/api/v1/admin/teachers/{prof_b}/profile",
                json=body,
                headers=teacher_headers(prof_a),
            )
            assert other.status_code == 403
            own = await client.put(
                f"/api/v1/admin/teachers/{prof_a}/profile",
                json=body,
                headers=teacher_headers(prof_a),
            )
            assert own.status_code == 200, own.text
            owner = await client.put(
                f"/api/v1/admin/teachers/{prof_b}/profile",
                json=body,
                headers=teacher_headers(uuid4(), owner=True),
            )
            assert owner.status_code == 200, owner.text

    run(scenario())


PROFESSOR_FORBIDDEN = [
    ("GET", "/api/v1/admin/presentation", None),
    ("PUT", "/api/v1/admin/presentation", {"tagline": {"fr": "x"}}),
    ("POST", "/api/v1/admin/presentation/publish", None),
    ("GET", "/api/v1/admin/class-levels", None),
    ("POST", "/api/v1/admin/class-levels", {"nameFr": "Niveau", "nameEn": "Level"}),
    ("PATCH", f"/api/v1/admin/class-levels/{uuid4()}", {"nameFr": "Niveau"}),
    ("PUT", "/api/v1/admin/class-levels/order", {"levelIds": []}),
    ("POST", f"/api/v1/admin/pass-restorations/{uuid4()}/retry", {"reason": "Support"}),
    ("POST", f"/api/v1/admin/bookings/{uuid4()}/cancel", {"reason": "Support"}),
    (
        "POST",
        f"/api/v1/admin/waitlist-entries/{uuid4()}/move",
        {"reason": "Support", "position": 1},
    ),
    ("POST", f"/api/v1/admin/waitlist-entries/{uuid4()}/offer", {"reason": "Support"}),
]


@pytest.mark.parametrize(("method", "path", "body"), PROFESSOR_FORBIDDEN)
def test_professor_is_denied_owner_only_sections(
    database_url: str, method: str, path: str, body
) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, _sessions):
            response = await client.request(
                method,
                path,
                json=body,
                headers=teacher_headers(uuid4(), key=key()) | {"If-Match": '"1"'},
            )
            assert response.status_code == 403, response.text

    run(scenario())
