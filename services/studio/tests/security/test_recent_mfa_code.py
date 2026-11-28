"""A teacher whose second factor is stale gets ``auth.recent_mfa_required`` on a 403 (014)."""

import asyncio
from collections.abc import Iterator
from pathlib import Path
from uuid import uuid4

import pytest
from fixtures.booking_api import booking_api, headers, migrated_url
from fixtures.planning import teacher_headers

URL = "/api/v1/me/teaching/current-class"


@pytest.fixture
def database_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url("sqlite", tmp_path, monkeypatch)


def test_stale_mfa_professor_gets_the_code_and_a_student_does_not(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, _sessions):
            stale = await client.get(URL, headers=teacher_headers(uuid4(), mfa=False))
            assert stale.status_code == 403
            assert stale.json()["code"] == "auth.recent_mfa_required"
            student = await client.get(URL, headers=headers(uuid4(), roles="student"))
            assert student.status_code == 403
            assert "code" not in student.json()

    asyncio.run(scenario())
