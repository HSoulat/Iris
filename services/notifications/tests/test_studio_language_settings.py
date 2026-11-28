"""The studio's English on/off setting decides the delivery language (FR-057)."""

import asyncio
import logging
from datetime import UTC, datetime
from pathlib import Path
from types import SimpleNamespace
from uuid import UUID, uuid4

import httpx
import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from notifications import db, studio_client
from notifications.domain.delivery import process_inbox
from notifications.domain.live_hub import hub
from notifications.events.inbox import accept_event
from notifications.models import NotificationDelivery
from notifications.observability import registry
from notifications.studio_client import LANGUAGE_SETTINGS_OPERATION, StudioLanguageSettings

ALEMBIC_INI = Path(__file__).parents[1] / "alembic.ini"
COUNTER = "notifications_studio_settings_unavailable_total"


class Clock:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


class Tokens:
    def __init__(self) -> None:
        self.requests: list[tuple[str, str]] = []

    async def get_access_token(self, audience: str, operation: str) -> str:
        self.requests.append((audience, operation))
        return "fake-token"


class Studio:
    """Transport-level stub of studio's internal route."""

    def __init__(self, enabled: bool | None = True) -> None:
        self.enabled = enabled  # None: studio is down
        self.calls = 0
        self.paths: list[str] = []
        self.auth: list[str | None] = []

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.calls += 1
        self.paths.append(request.url.path)
        self.auth.append(request.headers.get("Authorization"))
        if self.enabled is None:
            return httpx.Response(503, json={"code": "unavailable"})
        return httpx.Response(
            200, json={"defaultLanguage": "fr", "secondaryLanguageEnabled": self.enabled}
        )


def _settings(studio: Studio, clock: Clock) -> tuple[StudioLanguageSettings, Tokens]:
    tokens = Tokens()
    client = SimpleNamespace(
        base_url="http://studio.internal",
        audience="studio-internal",
        token_provider=tokens,
        http_client=httpx.AsyncClient(transport=httpx.MockTransport(studio.handler)),
    )
    return StudioLanguageSettings(client, clock=clock), tokens


def _counter() -> float:
    return registry.get_sample_value(COUNTER) or 0.0


def test_reads_the_setting_with_a_workload_token() -> None:
    studio, clock = Studio(True), Clock()
    settings, tokens = _settings(studio, clock)
    assert asyncio.run(settings.secondary_language_enabled()) is True
    assert studio.paths == ["/internal/v1/studio/language-settings"]
    assert studio.auth == ["Bearer fake-token"]
    assert tokens.requests == [("studio-internal", LANGUAGE_SETTINGS_OPERATION)]


def test_answer_is_cached_for_60_seconds_then_refreshed() -> None:
    studio, clock = Studio(True), Clock()
    settings, _ = _settings(studio, clock)

    async def scenario() -> list[bool]:
        seen = [await settings.secondary_language_enabled()]
        studio.enabled = False
        clock.now += 59
        seen.append(await settings.secondary_language_enabled())
        clock.now += 2
        seen.append(await settings.secondary_language_enabled())
        return seen

    assert asyncio.run(scenario()) == [True, True, False]
    assert studio.calls == 2


def test_unreachable_studio_without_cache_means_french_and_is_counted(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    studio, clock = Studio(None), Clock()
    settings, _ = _settings(studio, clock)
    before = _counter()
    records: list[logging.LogRecord] = []
    handler = logging.Handler(logging.WARNING)
    handler.emit = records.append  # type: ignore[method-assign]
    # A fresh logger: other tests' logging configuration may have disabled the module's own.
    logger = logging.Logger("test.studio_client")
    logger.addHandler(handler)
    monkeypatch.setattr(studio_client, "logger", logger)
    assert asyncio.run(settings.secondary_language_enabled()) is False
    assert _counter() == before + 1
    assert [r.levelno for r in records] == [logging.WARNING]


def test_unreachable_studio_keeps_an_unexpired_answer_then_falls_back() -> None:
    studio, clock = Studio(True), Clock()
    settings, _ = _settings(studio, clock)

    async def scenario() -> list[bool]:
        seen = [await settings.secondary_language_enabled()]
        studio.enabled = None
        clock.now += 61
        seen.append(await settings.secondary_language_enabled())
        studio.enabled = True
        clock.now += 1
        seen.append(await settings.secondary_language_enabled())
        return seen

    before = _counter()
    assert asyncio.run(scenario()) == [True, False, True]
    assert _counter() == before + 1


def test_unconfigured_client_counts_as_unavailable() -> None:
    settings = StudioLanguageSettings(None)
    before = _counter()
    assert asyncio.run(settings.secondary_language_enabled()) is False
    assert _counter() == before + 1


@pytest.mark.parametrize(
    ("enabled", "preferred", "stored"),
    [(True, "en", "en"), (False, "en", "fr"), (True, "fr", "fr"), (None, "en", "fr")],
)
def test_delivery_language_follows_the_studio_setting(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    enabled: bool | None,
    preferred: str,
    stored: str,
) -> None:
    url = f"sqlite+aiosqlite:///{tmp_path / 'n.sqlite'}"
    monkeypatch.setenv("NOTIFICATIONS_DATABASE_URL", url)
    monkeypatch.delenv("REDIS_URL", raising=False)
    config = Config(str(ALEMBIC_INI))
    command.upgrade(config, "head")
    engine = create_async_engine(url)
    monkeypatch.setattr(db, "engine", engine)
    monkeypatch.setattr(db, "session_factory", async_sessionmaker(engine, expire_on_commit=False))
    settings, _ = _settings(Studio(enabled), Clock())

    async def scenario() -> set[str]:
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
                    "data": {"teacherId": str(uuid4()), "classId": str(uuid4())},
                },
            )
            await session.commit()

        async def language(_user_id: UUID) -> str | None:
            return preferred

        async with db.session_factory() as session:
            await process_inbox(
                session,
                hub,
                language,
                secondary_language_enabled=settings.secondary_language_enabled,
            )
        async with db.session_factory() as session:
            return set((await session.scalars(select(NotificationDelivery.language))).all())

    assert asyncio.run(scenario()) == {stored}
