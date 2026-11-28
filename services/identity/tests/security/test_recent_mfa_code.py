"""An owner whose second factor is stale gets ``auth.recent_mfa_required`` on a 403 (014)."""

import asyncio
from collections.abc import Iterator
from pathlib import Path

import pytest
from fixtures.identity_api import as_user, identity_api, migrated_url

URL = "/api/v1/admin/attention/identity"


@pytest.fixture
def database_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url("sqlite", tmp_path, monkeypatch)


def test_stale_mfa_owner_gets_the_code_and_a_student_does_not(database_url: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            owner = await harness.add_user("owner@iris.test", ("owner",))
            student = await harness.add_user("student@iris.test")
            stale = await harness.client.get(
                URL, headers={**as_user(owner, "owner"), "X-Test-No-MFA": "1"}
            )
            assert stale.status_code == 403
            assert stale.json()["code"] == "auth.recent_mfa_required"
            denied = await harness.client.get(URL, headers=as_user(student, "student"))
            assert denied.status_code == 403
            assert "code" not in denied.json()

    asyncio.run(scenario())
