"""Only identity's workload token reaches the internal personal-data operations (T128)."""

import asyncio
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import uuid4

import pytest
from fixtures.booking_api import booking_api, headers, migrated_url

from studio.main import app


@pytest.fixture
def database_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url("sqlite", tmp_path, monkeypatch)


class _Verifier:
    def verify_access_token(self, token: str) -> dict:
        _, _, rest = token.partition(":")
        service, _, operation = rest.partition(":")
        now = datetime.now(UTC)
        return {
            "sub": f"service:{service}",
            "client_id": service,
            "token_use": "service",
            "iat": now.timestamp(),
            "exp": (now + timedelta(minutes=4)).timestamp(),
            "scope": operation,
        }


def test_personal_data_operations_deny_everyone_but_identity(
    database_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(app.state, "workload_token_verifier", _Verifier(), raising=False)
    user = uuid4()
    calls = [
        ("get", f"/internal/v1/personal-data/{user}", "studio.personal_data.read"),
        ("post", f"/internal/v1/personal-data/{user}/erase", "studio.personal_data.erase"),
    ]

    async def scenario() -> None:
        async with booking_api(database_url) as (client, _sessions):
            for method, path, operation in calls:
                send = getattr(client, method)
                for service in ("commerce", "notifications", "studio"):
                    bearer = {"Authorization": f"Bearer service:{service}:{operation}"}
                    assert (await send(path, headers=bearer)).status_code == 403
                wrong = {"Authorization": "Bearer service:identity:studio.teachers.read"}
                assert (await send(path, headers=wrong)).status_code == 403
                assert (await send(path)).status_code == 401
                for role in ("student", "professor", "owner"):
                    assert (await send(path, headers=headers(user, roles=role))).status_code == 401

    asyncio.run(scenario())
