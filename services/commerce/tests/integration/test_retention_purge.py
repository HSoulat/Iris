"""Daily purge of payer snapshots past their 10-year retention (T132, FR-061)."""

import asyncio
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import uuid4

import httpx
import pytest
from fixtures.commerce_api import migrated_url
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from commerce import db
from commerce.domain.finance import _people
from commerce.identity_client import IdentityClient
from commerce.jobs import retention_purge
from commerce.models import PaymentPartySnapshot


@pytest.fixture
def database_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url("sqlite", tmp_path, monkeypatch)


class _NoProfiles:
    async def post_json(self, path, payload, *, operation, expected_statuses, request_id=None):
        return httpx.Response(200, json={"items": []})


def _snapshot(retain_until: datetime) -> PaymentPartySnapshot:
    return PaymentPartySnapshot(
        student_user_id=uuid4(), name="Former", email="f@example.test", retain_until=retain_until
    )


def test_purge_deletes_expired_snapshots_and_keeps_the_rest(database_url: str) -> None:
    async def scenario() -> None:
        engine = create_async_engine(database_url)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        now = datetime.now(UTC)
        expired, kept, boundary = (
            _snapshot(now - timedelta(days=1)),
            _snapshot(now + timedelta(days=1)),
            _snapshot(now + timedelta(seconds=30)),
        )
        async with sessions() as session, session.begin():
            session.add_all([expired, kept, boundary])
        async with sessions() as session:
            assert await retention_purge.purge_expired(session, now=now) == 1
        async with sessions() as session:
            left = set((await session.scalars(select(PaymentPartySnapshot.student_user_id))).all())
            assert left == {kept.student_user_id, boundary.student_user_id}
            # Reports still read a retained snapshot, and nothing for a purged one.
            people = await _people(
                session,
                {expired.student_user_id, kept.student_user_id},
                IdentityClient(_NoProfiles()),
            )
            assert list(people) == [kept.student_user_id]
        async with sessions() as session:
            assert await retention_purge.purge_expired(session, now=now) == 0
        await engine.dispose()

    asyncio.run(scenario())


def test_main_checks_startup_configuration_then_purges(
    database_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    calls: list[str] = []
    monkeypatch.setattr(
        retention_purge, "assert_startup_configuration", lambda *_a, **_k: calls.append("assert")
    )

    async def scenario() -> int:
        engine = create_async_engine(database_url)
        factory = async_sessionmaker(engine, expire_on_commit=False)
        monkeypatch.setattr(db, "session_factory", factory)
        async with factory() as session, session.begin():
            session.add(_snapshot(datetime.now(UTC) - timedelta(days=1)))
        try:
            return await retention_purge.main()
        finally:
            await engine.dispose()

    assert asyncio.run(scenario()) == 1
    assert calls == ["assert"]
