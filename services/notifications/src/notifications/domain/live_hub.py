"""Fan live event hints out to authorized WebSocket connections on every replica.

Redis Pub/Sub (when REDIS_URL is set) carries frames between replicas; it is not durable.
Clients recover from REST on reconnect, so a lost frame never loses state.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import os
from dataclasses import dataclass, field
from typing import Any
from urllib.parse import urlsplit
from uuid import UUID

from fastapi import WebSocket

logger = logging.getLogger(__name__)
_CHANNEL = "iris:live-events"


@dataclass(eq=False)
class Connection:
    """A WebSocket bound to public scope (user_id None) or one user's current roles."""

    websocket: WebSocket
    user_id: UUID | None
    roles: frozenset[str] = field(default_factory=frozenset)


@dataclass(frozen=True, slots=True)
class Audience:
    """Who may receive a frame: public clients, named users, and/or role holders."""

    public: bool = False
    user_ids: frozenset[str] = frozenset()
    roles: frozenset[str] = frozenset()
    close_user_ids: frozenset[str] = frozenset()

    def allows(self, connection: Connection) -> bool:
        if self.public:
            return True
        if connection.user_id is None:
            return False
        return str(connection.user_id) in self.user_ids or bool(self.roles & connection.roles)


class LiveHub:
    def __init__(self) -> None:
        self.connections: set[Connection] = set()
        self._redis: Any = None
        self._listener: asyncio.Task | None = None

    async def start(self) -> None:
        url = os.environ.get("REDIS_URL")
        if not url:
            return
        # Redis is never used unauthenticated (feature 003 FR-005b). The URL holds the
        # password, so it never appears in the error or the logs.
        parts = urlsplit(url)
        if not parts.username or not parts.password:
            raise RuntimeError("REDIS_URL must include a username and password")
        from redis.asyncio import Redis

        self._redis = Redis.from_url(url)
        self._listener = asyncio.create_task(self._listen())

    async def stop(self) -> None:
        if self._listener is not None:
            self._listener.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await self._listener
        if self._redis is not None:
            await self._redis.aclose()

    async def publish(self, frame: dict[str, Any], audience: Audience) -> None:
        """Send locally, or through Redis so every replica (including this one) delivers."""
        message = {"frame": frame, "audience": _encode(audience)}
        if self._redis is not None:
            try:
                await self._redis.publish(_CHANNEL, json.dumps(message))
                return
            except Exception:  # Fall back to local delivery; REST stays authoritative.
                logger.warning("Live fan-out via Redis failed; delivering locally")
        await self._deliver(message)

    async def _listen(self) -> None:
        pubsub = self._redis.pubsub()
        await pubsub.subscribe(_CHANNEL)
        async for item in pubsub.listen():
            if item.get("type") == "message":
                try:
                    await self._deliver(json.loads(item["data"]))
                except (ValueError, KeyError):
                    logger.warning("Ignoring malformed live fan-out message")

    async def _deliver(self, message: dict[str, Any]) -> None:
        audience = _decode(message["audience"])
        for connection in list(self.connections):
            if connection.user_id is not None and str(connection.user_id) in (
                audience.close_user_ids
            ):
                self.connections.discard(connection)
                with contextlib.suppress(Exception):
                    await connection.websocket.close(code=4401)
                continue
            if audience.allows(connection):
                try:
                    await connection.websocket.send_json(message["frame"])
                except Exception:
                    self.connections.discard(connection)


def _encode(audience: Audience) -> dict[str, Any]:
    return {
        "public": audience.public,
        "userIds": sorted(audience.user_ids),
        "roles": sorted(audience.roles),
        "close": sorted(audience.close_user_ids),
    }


def _decode(value: dict[str, Any]) -> Audience:
    return Audience(
        public=bool(value.get("public")),
        user_ids=frozenset(value.get("userIds", [])),
        roles=frozenset(value.get("roles", [])),
        close_user_ids=frozenset(value.get("close", [])),
    )


hub = LiveHub()
