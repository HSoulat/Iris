"""Notifications in the recipient's saved language (FR-046, FR-048)."""

import asyncio
import os
from collections.abc import Iterator
from datetime import UTC, datetime
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from notifications import db
from notifications.domain.delivery import process_inbox, send_due
from notifications.domain.live_hub import hub
from notifications.events.inbox import accept_event
from notifications.models import NotificationDelivery

ALEMBIC_INI = Path(__file__).parents[2] / "alembic.ini"
POSTGRES_URL = os.environ.get("NOTIFICATIONS_TEST_POSTGRES_URL")


@pytest.fixture(params=["sqlite", "postgresql"])
def database_url(request, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    if request.param == "postgresql":
        if not POSTGRES_URL:
            pytest.skip("NOTIFICATIONS_TEST_POSTGRES_URL is not set")
        url = POSTGRES_URL
    else:
        url = f"sqlite+aiosqlite:///{tmp_path / 'n.sqlite'}"
    monkeypatch.setenv("NOTIFICATIONS_DATABASE_URL", url)
    monkeypatch.delenv("REDIS_URL", raising=False)
    config = Config(str(ALEMBIC_INI))
    command.downgrade(config, "base")
    command.upgrade(config, "head")
    engine = create_async_engine(url)
    monkeypatch.setattr(db, "engine", engine)
    monkeypatch.setattr(db, "session_factory", async_sessionmaker(engine, expire_on_commit=False))
    yield url
    command.downgrade(config, "base")


class CapturingEmail:
    def __init__(self) -> None:
        self.messages = []

    async def send(self, message) -> None:
        self.messages.append(message)


@pytest.mark.parametrize(
    ("saved", "stored", "subject"),
    [
        ("en", "en", "A booking changed for one of your classes"),
        ("fr", "fr", "Une réservation a changé pour l’un de vos cours"),
        (None, "fr", "Une réservation a changé pour l’un de vos cours"),
    ],
)
def test_delivery_language_follows_the_recipient_profile(
    database_url: str, saved: str | None, stored: str, subject: str
) -> None:
    async def scenario() -> None:
        teacher = uuid4()
        async with db.session_factory() as session:
            await accept_event(
                session,
                {
                    "eventId": str(uuid4()),
                    "eventType": "studio.booking.cancelled",
                    "aggregateType": "booking",
                    "aggregateId": str(uuid4()),
                    "aggregateVersion": 1,
                    "occurredAt": datetime.now(UTC).isoformat(),
                    "data": {"teacherId": str(teacher), "classId": str(uuid4())},
                },
            )
            await session.commit()

        async def language(user_id: UUID) -> str | None:
            assert user_id == teacher
            return saved

        async with db.session_factory() as session:
            await process_inbox(session, hub, language)
        async with db.session_factory() as session:
            delivery = await session.scalar(
                select(NotificationDelivery).where(NotificationDelivery.channel == "email")
            )
            assert delivery.language == stored

        email = CapturingEmail()

        async def lookup(_user_id: UUID) -> str:
            return "teacher@iris.test"

        async with db.session_factory() as session:
            await send_due(session, email_sender=email, push_sender=None, lookup_email=lookup)
        assert [message.subject for message in email.messages] == [subject]

    asyncio.run(scenario())


def test_language_lookup_failure_falls_back_to_french(database_url: str) -> None:
    async def scenario() -> None:
        async with db.session_factory() as session:
            await accept_event(
                session,
                {
                    "eventId": str(uuid4()),
                    "eventType": "studio.booking.confirmed",
                    "aggregateType": "booking",
                    "aggregateId": str(uuid4()),
                    "aggregateVersion": 1,
                    "occurredAt": datetime.now(UTC).isoformat(),
                    "data": {"teacherId": str(uuid4()), "classId": str(uuid4())},
                },
            )
            await session.commit()

        async def broken(_user_id: UUID) -> str | None:
            raise RuntimeError("identity unavailable")

        async with db.session_factory() as session:
            await process_inbox(session, hub, broken)
        async with db.session_factory() as session:
            languages = set((await session.scalars(select(NotificationDelivery.language))).all())
        assert languages == {"fr"}

    asyncio.run(scenario())


def test_professor_email_links_to_the_admin_roster(monkeypatch: pytest.MonkeyPatch) -> None:
    """The roster moved under /admin with the admin menu (feature 002 T076)."""
    from notifications.templates import professor_booking_email

    monkeypatch.setenv("IRIS_WEB_BASE_URL", "https://iris.example/")
    message = professor_booking_email.render(
        "studio.booking.confirmed", "class-1", "teacher@iris.test", "en"
    )
    assert "https://iris.example/admin/rosters/class-1" in message.text
    assert "/teacher/" not in message.text
