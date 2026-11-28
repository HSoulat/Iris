"""Feature 014: the former test-outbox route is gone and answers like any unknown path."""

import asyncio

import httpx
import pytest

from notifications.main import app


async def _get(path: str) -> httpx.Response:
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        return await client.get(path)


@pytest.mark.parametrize("environment", ["development", "test", "staging", "production"])
@pytest.mark.parametrize("path", ["/api/v1/test-outbox", "/api/v1/test-outbox?recipientId=x"])
def test_former_test_outbox_route_is_an_unknown_path(
    monkeypatch: pytest.MonkeyPatch, environment: str, path: str
) -> None:
    monkeypatch.setenv("IRIS_ENV", environment)
    monkeypatch.setenv("IRIS_TEST_SIGNIN", "true")
    monkeypatch.setenv("IRIS_MFA_OPTIONAL", "true")
    unknown = asyncio.run(_get("/api/v1/no-such-path"))
    former = asyncio.run(_get(path))
    assert former.status_code == unknown.status_code == 404
    # Only the echoed path and the per-request id may differ.
    ignored = {"instance", "requestId"}
    assert {k: v for k, v in former.json().items() if k not in ignored} == {
        k: v for k, v in unknown.json().items() if k not in ignored
    }
