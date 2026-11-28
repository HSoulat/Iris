"""The test sign-in bypass is gone (feature 014, FR-013, T022): its paths are plain 404s."""

import asyncio
from collections.abc import Iterator
from pathlib import Path

import pytest
from fixtures.identity_api import identity_api, migrated_url

PATHS = (
    ("GET", "/api/v1/auth/test-sign-in"),
    ("POST", "/api/v1/auth/test-sign-in"),
    ("POST", "/api/v1/auth/test-sign-in/reverify"),
)
UNKNOWN = "/api/v1/auth/no-such-path-for-sure"
VOLATILE = {"instance", "requestId", "request_id", "traceId"}


@pytest.fixture
def database_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url("sqlite", tmp_path, monkeypatch)


def _stable(response) -> tuple[int, dict | str]:
    try:
        body = response.json()
    except ValueError:
        return response.status_code, response.text
    if isinstance(body, dict):
        body = {k: v for k, v in body.items() if k not in VOLATILE}
    return response.status_code, body


@pytest.mark.parametrize("environment", ["development", "test", "staging", "production"])
def test_bypass_paths_answer_like_unknown_paths(
    database_url: str, monkeypatch: pytest.MonkeyPatch, environment: str
) -> None:
    monkeypatch.setenv("IRIS_ENV", environment)

    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            expected = _stable(await harness.client.request("POST", UNKNOWN, json={}))
            assert expected[0] == 404
            for method, path in PATHS:
                kwargs = {"json": {}} if method == "POST" else {}
                response = await harness.client.request(method, path, **kwargs)
                assert _stable(response) == expected, (method, path)

    asyncio.run(scenario())
