"""Only identity's workload token reaches the internal personal-data operations (T128)."""

import asyncio
from collections.abc import Iterator
from pathlib import Path
from uuid import uuid4

import pytest
from fixtures.commerce_api import commerce_api, headers, migrated_url
from integration.test_personal_data import _Verifier

from commerce.main import app


@pytest.fixture
def database_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url("sqlite", tmp_path, monkeypatch)


def test_personal_data_operations_deny_everyone_but_identity(
    database_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(app.state, "workload_token_verifier", _Verifier(), raising=False)
    user = uuid4()
    calls = [
        ("get", f"/internal/v1/personal-data/{user}", "commerce.personal_data.read"),
        ("post", f"/internal/v1/personal-data/{user}/erase", "commerce.personal_data.erase"),
    ]

    async def scenario() -> None:
        async with commerce_api(database_url) as harness:
            for method, path, operation in calls:
                send = getattr(harness.client, method)
                for service in ("studio", "notifications", "commerce"):
                    bearer = {"Authorization": f"Bearer service:{service}:{operation}"}
                    assert (await send(path, headers=bearer)).status_code == 403
                wrong = {"Authorization": "Bearer service:identity:commerce.payment_facts.read"}
                assert (await send(path, headers=wrong)).status_code == 403
                assert (await send(path)).status_code == 401
                for role in ("student", "professor", "owner"):
                    assert (await send(path, headers=headers(user, roles=role))).status_code == 401

    asyncio.run(scenario())
