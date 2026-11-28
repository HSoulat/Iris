"""Per-process sliding-window request limiter (feature 011, research R5).

Keys (client addresses) live in a bounded LRU so a flood from many sources cannot exhaust
memory. Per process: with N replicas a key can make up to N times the limit per window.
"""

from __future__ import annotations

import math
import time
from collections import OrderedDict, deque
from collections.abc import Callable

_MAX_KEYS = 1024


class SlidingWindowLimiter:
    """Allow ``limit`` hits per key in any ``window`` seconds."""

    def __init__(
        self,
        limit: int = 10,
        window: float = 60.0,
        *,
        max_keys: int = _MAX_KEYS,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self.limit = limit
        self.window = window
        self.max_keys = max_keys
        self.clock = clock
        self._hits: OrderedDict[str, deque[float]] = OrderedDict()

    def check(self, key: str) -> int | None:
        """Count a hit; return ``None`` if allowed, else the seconds to wait."""
        now = self.clock()
        hits = self._hits.get(key)
        if hits is None:
            hits = self._hits[key] = deque()
        self._hits.move_to_end(key)
        while len(self._hits) > self.max_keys:
            self._hits.popitem(last=False)
        while hits and now - hits[0] >= self.window:
            hits.popleft()
        if len(hits) >= self.limit:
            return max(1, math.ceil(self.window - (now - hits[0])))
        hits.append(now)
        return None
