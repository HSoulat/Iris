"""The VAT setting is owner-only and needs recent MFA; denials change and audit nothing."""

import asyncio
from collections.abc import Iterator
from pathlib import Path
from uuid import uuid4

import pytest
from fixtures.commerce_api import async_fake_identity, commerce_api, headers, migrated_url
from sqlalchemy import func, select

from commerce.models import VatSetting

BODY = {"status": "registered", "rateBp": 2000}


@pytest.fixture
def database_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url("sqlite", tmp_path, monkeypatch)


def test_anonymous_students_and_professors_are_denied(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness, async_fake_identity() as identity:
            url = "/api/v1/admin/vat-setting"
            assert (await harness.client.get(url)).status_code == 401
            assert (await harness.client.put(url, json=BODY)).status_code == 401
            for roles in ("student", "professor"):
                who = headers(uuid4(), roles=roles)
                assert (await harness.client.get(url, headers=who)).status_code == 403
                assert (await harness.client.put(url, json=BODY, headers=who)).status_code == 403
            assert identity.events == []
            async with harness.sessions() as session:
                assert await session.scalar(select(func.count()).select_from(VatSetting)) == 1

    asyncio.run(scenario())


def test_owner_without_recent_mfa_is_denied(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness, async_fake_identity() as identity:
            url = "/api/v1/admin/vat-setting"
            stale = {**headers(uuid4(), roles="owner"), "X-Test-No-MFA": "1"}
            assert (await harness.client.get(url, headers=stale)).status_code == 403
            assert (await harness.client.put(url, json=BODY, headers=stale)).status_code == 403
            assert identity.events == []

    asyncio.run(scenario())
