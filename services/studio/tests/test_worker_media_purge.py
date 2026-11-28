"""Unreferenced studio images are never purged by the worker (007 FR-027d, T078)."""

import asyncio
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
from fixtures.booking_api import booking_api, migrated_url
from sqlalchemy import select

from studio import db, worker
from studio.models import MediaAsset


@pytest.fixture
def database_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url("sqlite", tmp_path, monkeypatch)


def asset(age_days: int) -> MediaAsset:
    return MediaAsset(
        id=uuid4(),
        alt_text="Image",
        variant_480=b"a",
        variant_960=b"b",
        variant_1600=b"c",
        width=10,
        height=10,
        uploaded_by_user_id=uuid4(),
        created_at=datetime.now(UTC) - timedelta(days=age_days),
    )


async def remaining(sessions) -> set[UUID]:
    async with sessions() as session:
        return {row.id for row in await session.scalars(select(MediaAsset))}


def test_worker_keeps_unreferenced_assets_older_than_30_days(
    database_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    old, recent = asset(90), asset(5)

    async def scenario() -> None:
        async with booking_api(database_url) as (_client, sessions):
            async with sessions() as session, session.begin():
                session.add_all([old, recent])
            monkeypatch.setattr(db, "session_factory", sessions)
            state = SimpleNamespace(commerce_client=None, notifications_client=None)
            await worker.run_once(state)
            assert await remaining(sessions) == {old.id, recent.id}

    asyncio.run(scenario())
