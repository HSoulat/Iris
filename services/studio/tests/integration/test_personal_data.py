"""Internal personal-data slice and erase step for the student export and deletion (T128)."""

import asyncio
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from fixtures.booking_api import add_class, booking_api, headers, key, migrated_url
from sqlalchemy import select

from studio.main import app
from studio.models import AttendanceRecord, Booking, WaitlistEntry

OWNER = "owner"


@pytest.fixture
def database_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url("sqlite", tmp_path, monkeypatch)


class _Verifier:
    def verify_access_token(self, token: str) -> dict:
        _, _, rest = token.partition(":")
        service, _, operation = rest.partition(":")
        now = datetime.now(UTC)
        return {
            "sub": f"service:{service}",
            "client_id": service,
            "token_use": "service",
            "iat": now.timestamp(),
            "exp": (now + timedelta(minutes=4)).timestamp(),
            "scope": operation,
        }


READ = {"Authorization": "Bearer service:identity:studio.personal_data.read"}
ERASE = {"Authorization": "Bearer service:identity:studio.personal_data.erase"}


def _path(user: UUID, suffix: str = "") -> str:
    return f"/internal/v1/personal-data/{user}{suffix}"


async def _past_booking(sessions, student: UUID, status: str = "attended") -> UUID:
    class_id = await add_class(sessions, starts_in=timedelta(days=-2))
    booking_id = uuid4()
    async with sessions() as session, session.begin():
        session.add(
            Booking(
                id=booking_id,
                class_session_id=class_id,
                student_user_id=student,
                status=status,
                price_minor=0,
                currency="EUR",
                idempotency_key=key(),
                version=1,
            )
        )
        await session.flush()
        session.add(
            AttendanceRecord(
                booking_id=booking_id,
                recorded_by_user_id=uuid4(),
                status="attended",
                recorded_at=datetime.now(UTC),
            )
        )
    return booking_id


def test_slice_returns_bookings_waitlist_and_attendance_to_identity_only(
    database_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(app.state, "workload_token_verifier", _Verifier(), raising=False)

    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            student, other = uuid4(), uuid4()
            upcoming = await add_class(sessions)
            full = await add_class(sessions, capacity=1, price_minor=1000)
            assert (
                await client.post(
                    f"/api/v1/classes/{upcoming}/bookings", headers=headers(student, key())
                )
            ).status_code == 201
            await client.post(f"/api/v1/classes/{full}/bookings", headers=headers(other, key()))
            assert (
                await client.post(
                    f"/api/v1/classes/{full}/bookings", headers=headers(student, key())
                )
            ).status_code == 202
            await _past_booking(sessions, student)
            await _past_booking(sessions, other)

            response = await client.get(_path(student), headers=READ)
            assert response.status_code == 200, response.text
            body = response.json()
            assert body["service"] == "studio"
            data = body["data"]
            assert len(data["bookings"]) == 2
            assert len(data["waitlistEntries"]) == 1
            assert [item["status"] for item in data["attendance"]] == ["attended"]
            assert {item["classId"] for item in data["bookings"]} >= {str(upcoming)}
            assert str(other) not in response.text

            # Only an identity workload holding the scope, and no one else.
            for denied in (
                {"Authorization": "Bearer service:commerce:studio.personal_data.read"},
                {"Authorization": "Bearer service:notifications:studio.personal_data.read"},
                {"Authorization": "Bearer service:identity:studio.personal_data.erase"},
            ):
                assert (await client.get(_path(student), headers=denied)).status_code == 403
            assert (await client.get(_path(student))).status_code == 401
            assert (await client.get(_path(student), headers=headers(student))).status_code == 401

    asyncio.run(scenario())


def test_erase_is_idempotent_and_deidentifies_history(
    database_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(app.state, "workload_token_verifier", _Verifier(), raising=False)

    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            student, other = uuid4(), uuid4()
            upcoming = await add_class(sessions)
            full = await add_class(sessions, capacity=1, price_minor=1000)
            await client.post(
                f"/api/v1/classes/{upcoming}/bookings", headers=headers(student, key())
            )
            await client.post(f"/api/v1/classes/{full}/bookings", headers=headers(other, key()))
            await client.post(f"/api/v1/classes/{full}/bookings", headers=headers(student, key()))
            past = await _past_booking(sessions, student)
            kept = await _past_booking(sessions, other)

            assert (await client.post(_path(student, "/erase"), headers=READ)).status_code == 403
            assert (await client.post(_path(student, "/erase"))).status_code == 401
            first = await client.post(_path(student, "/erase"), headers=ERASE)
            second = await client.post(_path(student, "/erase"), headers=ERASE)
            assert first.status_code == second.status_code == 204

            async with sessions() as session:
                assert (
                    await session.scalars(select(Booking).where(Booking.student_user_id == student))
                ).all() == []
                assert (
                    await session.scalars(
                        select(WaitlistEntry).where(WaitlistEntry.student_user_id == student)
                    )
                ).all() == []
                tombstoned = await session.get(Booking, past)
                assert tombstoned.student_user_id not in (student, other)
                assert (
                    await session.scalar(
                        select(AttendanceRecord).where(AttendanceRecord.booking_id == past)
                    )
                ) is not None
                # The upcoming booking went through the normal cancellation path.
                cancelled = (
                    await session.scalars(
                        select(Booking).where(
                            Booking.class_session_id == upcoming, Booking.status == "cancelled"
                        )
                    )
                ).all()
                assert len(cancelled) == 1
                assert cancelled[0].cancel_reason == "student_cancellation"
                assert cancelled[0].student_user_id == tombstoned.student_user_id
                withdrawn = (
                    await session.scalars(
                        select(WaitlistEntry).where(WaitlistEntry.class_session_id == full)
                    )
                ).all()
                assert [e.status for e in withdrawn if e.status == "withdrawn"] == ["withdrawn"]
                assert (await session.get(Booking, kept)).student_user_id == other

            # Nothing is left for the slice to return.
            empty = (await client.get(_path(student), headers=READ)).json()["data"]
            assert empty["bookings"] == empty["waitlistEntries"] == empty["attendance"] == []

    asyncio.run(scenario())


def test_roster_shows_former_student_without_a_profile(
    database_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            from studio.api import rosters

            class _NoProfiles:
                async def post_json(self, path, payload, **kwargs):
                    import httpx

                    return httpx.Response(200, json={"items": []})

            app.state.identity_client = _NoProfiles()
            teacher = uuid4()
            class_id = await add_class(sessions, teacher_id=teacher)
            await client.post(
                f"/api/v1/classes/{class_id}/bookings", headers=headers(uuid4(), key())
            )
            roster = await client.get(
                f"/api/v1/classes/{class_id}/roster", headers=headers(uuid4(), roles=OWNER)
            )
            assert roster.status_code == 200
            assert roster.json()["attendees"][0]["name"] == "Former student"
            # Feature 007 (FR-040): the contract's flag, so the client need not match the name.
            assert roster.json()["attendees"][0]["deletedStudent"] is True
            assert rosters is not None

    asyncio.run(scenario())
