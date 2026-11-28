"""Finance adjustments are owner-only and need recent MFA; denials audit and store nothing."""

import asyncio
from collections.abc import Iterator
from pathlib import Path
from uuid import uuid4

import pytest
from fixtures.commerce_api import async_fake_identity, commerce_api, headers, key, migrated_url
from sqlalchemy import func, select

from commerce.models import FinanceAdjustment

URL = "/api/v1/admin/finance/adjustments"
PARAMS = {"fromDate": "2026-09-01", "toDate": "2026-09-30"}
BODY = {"paymentId": str(uuid4()), "amountMinor": -100, "reason": "Correction"}


@pytest.fixture
def database_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url("sqlite", tmp_path, monkeypatch)


async def _attempts(harness, who):
    return [
        await harness.client.post(URL, json=BODY, headers=who),
        await harness.client.get(URL, params=PARAMS, headers=who),
    ]


def test_anonymous_callers_are_unauthenticated(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness, async_fake_identity() as identity:
            for response in await _attempts(harness, {"Idempotency-Key": key()}):
                assert response.status_code == 401
            assert identity.events == []

    asyncio.run(scenario())


def test_non_owners_and_stale_mfa_are_denied(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness, async_fake_identity() as identity:
            callers = [headers(uuid4(), key(), roles=r) for r in ("student", "professor")]
            callers.append({**headers(uuid4(), key(), roles="owner"), "X-Test-No-MFA": "1"})
            for who in callers:
                for response in await _attempts(harness, who):
                    assert response.status_code == 403, who
            assert identity.events == []
            async with harness.sessions() as session:
                count = await session.scalar(select(func.count()).select_from(FinanceAdjustment))
            assert count == 0

    asyncio.run(scenario())
