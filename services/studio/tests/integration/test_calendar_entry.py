"""Calendar entry for a booking (FR-021, research §8): one RFC 5545 VEVENT, owner only."""

import asyncio
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from fixtures.booking_api import add_class, booking_api, headers, key, migrated_url
from fixtures.planning import add_location
from sqlalchemy import update

from studio.models import Booking, ClassSession


@pytest.fixture(params=["sqlite", "postgresql"])
def database_url(request, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url(request.param, tmp_path, monkeypatch)


def test_owner_downloads_one_vevent_in_their_language(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            class_id = await add_class(sessions)
            room = await add_location(sessions, "Salle 1")
            async with sessions() as session, session.begin():
                await session.execute(
                    update(ClassSession)
                    .where(ClassSession.id == class_id)
                    .values(title="Vinyasa, du soir", title_en="Evening vinyasa", location_id=room)
                )
            alice = uuid4()
            booking = (
                await client.post(
                    f"/api/v1/classes/{class_id}/bookings", headers=headers(alice, key())
                )
            ).json()
            path = f"/api/v1/bookings/{booking['id']}/calendar.ics"

            french = await client.get(path, headers=headers(alice))
            assert french.status_code == 200, french.text
            assert french.headers["content-type"].startswith("text/calendar")
            body = french.text
            assert body.startswith("BEGIN:VCALENDAR\r\n")
            assert body.count("BEGIN:VEVENT") == 1
            assert "SUMMARY:Vinyasa\\, du soir\r\n" in body
            assert "LOCATION:Salle 1\r\n" in body
            assert f"UID:booking-{booking['id']}@iris\r\n" in body
            dtstart = next(line for line in body.split("\r\n") if line.startswith("DTSTART:"))
            assert dtstart.endswith("Z") and len(dtstart) == len("DTSTART:20261014T163000Z")
            assert body.rstrip("\r\n").endswith("END:VCALENDAR")

            english = await client.get(path, params={"lang": "en"}, headers=headers(alice))
            assert "SUMMARY:Evening vinyasa\r\n" in english.text

            other = await client.get(path, headers=headers(uuid4()))
            assert other.status_code == 404

    asyncio.run(scenario())


def test_past_or_cancelled_bookings_have_no_calendar_entry(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            alice = uuid4()
            class_id = await add_class(sessions)
            booking = (
                await client.post(
                    f"/api/v1/classes/{class_id}/bookings", headers=headers(alice, key())
                )
            ).json()
            async with sessions() as session, session.begin():
                await session.execute(
                    update(Booking)
                    .where(Booking.id == UUID(booking["id"]))
                    .values(status="cancelled")
                )
            path = f"/api/v1/bookings/{booking['id']}/calendar.ics"
            assert (await client.get(path, headers=headers(alice))).status_code == 404

            past_class = await add_class(sessions, starts_in=timedelta(days=3))
            past = (
                await client.post(
                    f"/api/v1/classes/{past_class}/bookings", headers=headers(alice, key())
                )
            ).json()
            async with sessions() as session, session.begin():
                yesterday = datetime.now(UTC) - timedelta(days=1)
                await session.execute(
                    update(ClassSession)
                    .where(ClassSession.id == past_class)
                    .values(starts_at=yesterday, ends_at=yesterday + timedelta(hours=1))
                )
            path = f"/api/v1/bookings/{past['id']}/calendar.ics"
            assert (await client.get(path, headers=headers(alice))).status_code == 404

    asyncio.run(scenario())
