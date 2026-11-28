"""Feature 003 (FR-005b, SC-007): Redis is never used without a username and password."""

import asyncio

import pytest
import redis.asyncio

from notifications.domain.live_hub import LiveHub


class _FakeRedis:
    def pubsub(self):  # the listener task is cancelled before it does anything useful
        raise asyncio.CancelledError


@pytest.mark.parametrize("url", ["redis://host:6379/0", "redis://:pw@host/0"])
def test_url_without_credentials_is_refused(monkeypatch: pytest.MonkeyPatch, url: str) -> None:
    monkeypatch.setenv("REDIS_URL", url)
    monkeypatch.setattr(redis.asyncio.Redis, "from_url", lambda *a, **k: _FakeRedis())
    with pytest.raises(RuntimeError) as error:
        asyncio.run(LiveHub().start())
    assert str(error.value) == "REDIS_URL must include a username and password"
    assert "pw" not in str(error.value) and "host" not in str(error.value)


def test_url_with_credentials_is_accepted(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("REDIS_URL", "redis://iris:pw@host:6379/0")
    monkeypatch.setattr(redis.asyncio.Redis, "from_url", lambda *a, **k: _FakeRedis())

    async def scenario() -> None:
        hub = LiveHub()
        await hub.start()
        hub._listener.cancel()

    asyncio.run(scenario())
