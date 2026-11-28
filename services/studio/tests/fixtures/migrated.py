"""Run API scenarios against an Alembic-migrated database (SQLite, or PostgreSQL when set).

Set ``STUDIO_TEST_POSTGRES_URL`` to a disposable ``postgresql+asyncpg://`` database to run the
same cases on PostgreSQL; the schema is downgraded to base before and after each case.
"""

import asyncio
import os
from collections.abc import Awaitable, Callable, Iterator, Mapping
from pathlib import Path
from uuid import UUID

import httpx
import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from fixtures.public_api import public_api_client
from fixtures.public_catalog import add_catalog_records

ALEMBIC_INI = Path(__file__).parents[2] / "alembic.ini"
POSTGRES_URL = os.environ.get("STUDIO_TEST_POSTGRES_URL")


@pytest.fixture(params=["sqlite", "postgresql"])
def migrated_database_url(
    request: pytest.FixtureRequest, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> Iterator[str]:
    """Yield a database URL whose schema was created by running every migration."""
    if request.param == "postgresql":
        if not POSTGRES_URL:
            pytest.skip("STUDIO_TEST_POSTGRES_URL is not set")
        database_url = POSTGRES_URL
    else:
        database_url = f"sqlite+aiosqlite:///{tmp_path / 'studio.sqlite'}"
    monkeypatch.setenv("STUDIO_DATABASE_URL", database_url)
    config = Config(str(ALEMBIC_INI))
    command.downgrade(config, "base")
    command.upgrade(config, "heads")
    yield database_url
    command.downgrade(config, "base")


Scenario = Callable[[httpx.AsyncClient, async_sessionmaker[AsyncSession]], Awaitable[None]]


def run_public(
    database_url: str,
    records: list[object],
    scenario: Scenario,
    teacher_names: Mapping[UUID, str] | None = None,
) -> None:
    """Insert ``records`` then run ``scenario`` with an anonymous API client."""

    async def run() -> None:
        engine = create_async_engine(database_url)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        try:
            async with sessions() as session, session.begin():
                await add_catalog_records(session, records)
            async with public_api_client(sessions, teacher_names or {}) as client:
                await scenario(client, sessions)
        finally:
            await engine.dispose()

    asyncio.run(run())
