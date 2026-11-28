"""An owner whose second factor is stale gets ``auth.recent_mfa_required`` on a 403 (014)."""

import asyncio
from collections.abc import Iterator
from pathlib import Path
from uuid import uuid4

import pytest
from fixtures.commerce_api import commerce_api, headers, migrated_url

URL = "/api/v1/admin/vat-setting"


@pytest.fixture
def database_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url("sqlite", tmp_path, monkeypatch)


def test_stale_mfa_owner_gets_the_code_and_a_student_does_not(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness:
            stale = {**headers(uuid4(), roles="owner"), "X-Test-No-MFA": "1"}
            response = await harness.client.get(URL, headers=stale)
            assert response.status_code == 403
            assert response.json()["code"] == "auth.recent_mfa_required"
            student = await harness.client.get(URL, headers=headers(uuid4(), roles="student"))
            assert student.status_code == 403
            assert "code" not in student.json()

    asyncio.run(scenario())
