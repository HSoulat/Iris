"""Audit event list performance on PostgreSQL (feature 002, T111, FR-028, research §28).

Seeds 10,000 audit events and asserts that the first page (50 rows) and one filtered search
each answer in under one second, measured around the in-process request. Runs only with
``IDENTITY_TEST_POSTGRES_URL``; select with ``-m list_performance``.
"""

import asyncio
import time
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import uuid4

import pytest
from fixtures.identity_api import as_user, identity_api, migrated_url
from sqlalchemy import insert

from identity.models.accounts import SecurityAuditEvent

pytestmark = pytest.mark.list_performance

ROWS = 10_000
LIMIT_SECONDS = 1.0


@pytest.fixture
def database_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url("postgresql", tmp_path, monkeypatch)


def test_audit_events_first_page_and_filtered_search(database_url: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            owner = await harness.add_user("owner@iris.test", ("owner",))
            actor = uuid4()
            base = datetime.now(UTC) - timedelta(days=30)
            async with harness.sessions() as session, session.begin():
                await session.execute(
                    insert(SecurityAuditEvent),
                    [
                        {
                            "id": uuid4(),
                            "event_type": "support.refund_retried" if index % 10 == 0 else "auth.x",
                            "occurred_at": base + timedelta(seconds=index),
                            "event_metadata": {},
                        }
                        for index in range(ROWS)
                    ],
                )
            who = as_user(owner, "owner")
            url = "/api/v1/security/audit-events"
            for params in (
                None,
                {"eventType": "support."},
                {"actorId": str(actor), "eventType": "support."},
                {"from": (base + timedelta(hours=1)).isoformat()},
            ):
                started = time.perf_counter()
                response = await harness.client.get(url, params=params, headers=who)
                elapsed = time.perf_counter() - started
                assert response.status_code == 200, response.text
                assert elapsed < LIMIT_SECONDS, f"{params} took {elapsed:.2f}s"
            first = (await harness.client.get(url, headers=who)).json()
            assert len(first["items"]) == 50 and first["page"]["nextCursor"]

    asyncio.run(scenario())
