"""Commerce attention items: professors see nothing, students and anonymous are denied."""

import asyncio
from collections.abc import Iterator
from pathlib import Path
from uuid import uuid4

import pytest
from fixtures.commerce_api import commerce_api, headers, migrated_url
from integration.test_attention import PATH, _seed_refunds


@pytest.fixture
def database_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url("sqlite", tmp_path, monkeypatch)


def test_professor_gets_an_empty_list_even_with_failed_refunds(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness:
            await _seed_refunds(harness.sessions, ["failed"])
            response = await harness.client.get(PATH, headers=headers(uuid4(), roles="professor"))
            assert response.status_code == 200
            assert response.json() == {"items": []}

    asyncio.run(scenario())


def test_student_and_anonymous_are_denied(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness:
            assert (await harness.client.get(PATH)).status_code == 401
            student = headers(uuid4(), roles="student")
            assert (await harness.client.get(PATH, headers=student)).status_code == 403

    asyncio.run(scenario())


@pytest.mark.parametrize("roles", ["owner", "professor"])
def test_staff_without_recent_mfa_are_denied(database_url: str, roles: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness:
            stale = {**headers(uuid4(), roles=roles), "X-Test-No-MFA": "1"}
            assert (await harness.client.get(PATH, headers=stale)).status_code == 403

    asyncio.run(scenario())
