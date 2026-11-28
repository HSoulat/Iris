import asyncio
from datetime import UTC, datetime
from uuid import uuid4

import pytest
from iris_events.orm import record_delivery_failure, replay_dead_letter
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from identity.events.outbox import OutboxEvent, enqueue_event


def test_outbox_event_uses_callers_transaction_and_tracks_retry_state() -> None:
    async def run() -> None:
        engine = create_async_engine("sqlite+aiosqlite:///:memory:")
        async with engine.begin() as connection:
            await connection.run_sync(OutboxEvent.__table__.create)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        event_id = uuid4()
        async with sessions() as session:
            async with session.begin():
                event = await enqueue_event(
                    session,
                    event_id=event_id,
                    event_type="identity.security.audit.created",
                    aggregate_type="security_audit",
                    aggregate_id=uuid4(),
                    aggregate_version=1,
                    occurred_at=datetime.now(UTC),
                    data={},
                )
                assert event.event_id == event_id
                await session.rollback()
        async with sessions() as session:
            assert (await session.scalars(select(OutboxEvent))).all() == []
        event = OutboxEvent(
            event_id=event_id,
            event_type="identity.security.audit.created",
            aggregate_type="security_audit",
            aggregate_id=uuid4(),
            aggregate_version=1,
            occurred_at=datetime.now(UTC),
            data={},
            attempts=0,
        )
        record_delivery_failure(
            event,
            error_code="transport_error",
            now=datetime(2026, 1, 1, tzinfo=UTC),
            max_attempts=1,
        )
        assert event.dead_lettered_at == datetime(2026, 1, 1, tzinfo=UTC)
        assert event.next_attempt_at is None
        replay_dead_letter(event, now=datetime(2026, 1, 2, tzinfo=UTC))
        assert event.attempts == 0
        assert event.next_attempt_at == datetime(2026, 1, 2, tzinfo=UTC)
        assert event.dead_lettered_at is None
        await engine.dispose()

    asyncio.run(run())


def test_outbox_rejects_non_allowlisted_event_data() -> None:
    async def run() -> None:
        engine = create_async_engine("sqlite+aiosqlite:///:memory:")
        async with engine.begin() as connection:
            await connection.run_sync(OutboxEvent.__table__.create)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        async with sessions() as session:
            with pytest.raises(ValueError, match="not allowed"):
                await enqueue_event(
                    session,
                    event_id=uuid4(),
                    event_type="studio.class.updated",
                    aggregate_type="class",
                    aggregate_id=uuid4(),
                    aggregate_version=1,
                    occurred_at=datetime.now(UTC),
                    data={"studentEmail": "student@example.test"},
                )
        await engine.dispose()

    asyncio.run(run())
