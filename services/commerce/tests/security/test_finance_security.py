"""Finance figures and reports are owner-only and need recent MFA; denials audit and send
nothing (FR-034)."""

import asyncio
from collections.abc import Iterator
from pathlib import Path
from uuid import uuid4

import pytest
from fixtures.commerce_api import async_fake_identity, commerce_api, headers, migrated_url

PARAMS = {"fromDate": "2026-09-01", "toDate": "2026-09-30"}
SUMMARY = "/api/v1/admin/finance/summary"
REPORT = "/api/v1/admin/finance/report"


@pytest.fixture
def database_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url("sqlite", tmp_path, monkeypatch)


def _requests(harness, who: dict[str, str] | None):
    """Every finance request an unauthorized caller could try."""
    return [
        harness.client.get(SUMMARY, params=PARAMS, headers=who),
        harness.client.get(REPORT, params={**PARAMS, "format": "csv"}, headers=who),
        harness.client.get(REPORT, params={**PARAMS, "format": "pdf", "lang": "en"}, headers=who),
    ]


def test_anonymous_callers_are_unauthenticated(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness, async_fake_identity() as identity:
            for request in _requests(harness, None):
                assert (await request).status_code == 401
            assert identity.events == []

    asyncio.run(scenario())


def test_students_and_professors_are_denied(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness, async_fake_identity() as identity:
            for roles in ("student", "professor", "student,professor"):
                who = headers(uuid4(), roles=roles)
                for request in _requests(harness, who):
                    response = await request
                    assert response.status_code == 403, roles
                    assert b"BOM" not in response.content
            assert identity.events == []

    asyncio.run(scenario())


def test_owner_without_recent_mfa_is_denied(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness, async_fake_identity() as identity:
            stale = {**headers(uuid4(), roles="owner"), "X-Test-No-MFA": "1"}
            for request in _requests(harness, stale):
                assert (await request).status_code == 403
            assert identity.events == []

    asyncio.run(scenario())


def test_owner_with_recent_mfa_is_allowed(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness, async_fake_identity() as identity:
            who = headers(uuid4(), roles="owner")
            assert (
                await harness.client.get(SUMMARY, params=PARAMS, headers=who)
            ).status_code == 200
            report = await harness.client.get(
                REPORT, params={**PARAMS, "format": "csv"}, headers=who
            )
            assert report.status_code == 200
            assert [event["eventType"] for event in identity.events] == [
                "finance.report.downloaded"
            ]

    asyncio.run(scenario())
