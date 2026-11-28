"""Notifications' REST client for the studio-owned English on/off setting (FR-057).

The studio decides whether English is on. Answers are cached for 60 seconds. When the studio
cannot answer and no unexpired answer exists, English counts as off, so mail goes out in French.
"""

from __future__ import annotations

import logging
import time
from collections.abc import Callable
from uuid import uuid4

import httpx
from iris_observability.http import request_context_headers

from notifications.observability import studio_settings_unavailable

LANGUAGE_SETTINGS_OPERATION = "studio.language_settings.read"
CACHE_SECONDS = 60.0

logger = logging.getLogger(__name__)


class StudioUnavailable(Exception):
    """The studio did not give a valid answer."""


class StudioLanguageSettings:
    """Read whether the secondary language (English) is enabled, with a 60 s cache."""

    def __init__(self, client, clock: Callable[[], float] = time.monotonic) -> None:
        self.client = client
        self._clock = clock
        self._enabled: bool | None = None
        self._fetched_at = 0.0

    async def secondary_language_enabled(self) -> bool:
        """Return the studio setting; False (French only) when it is unknown."""
        if self._enabled is not None and self._clock() - self._fetched_at < CACHE_SECONDS:
            return self._enabled
        try:
            enabled = await self._fetch()
        except StudioUnavailable:
            self._enabled = None
            studio_settings_unavailable.inc()
            logger.warning("Studio language settings unavailable; sending in French")
            return False
        self._enabled = enabled
        self._fetched_at = self._clock()
        return enabled

    async def _fetch(self) -> bool:
        if self.client is None:
            raise StudioUnavailable("Studio internal client is not configured")
        try:
            token = await self.client.token_provider.get_access_token(
                self.client.audience, LANGUAGE_SETTINGS_OPERATION
            )
            headers = request_context_headers(str(uuid4()))
            headers["Authorization"] = f"Bearer {token}"
            response = await self.client.http_client.get(
                f"{self.client.base_url}/internal/v1/studio/language-settings",
                headers=headers,
            )
            response.raise_for_status()
            enabled = response.json()["secondaryLanguageEnabled"]
        except (httpx.HTTPError, AttributeError, ValueError, KeyError, TypeError) as error:
            raise StudioUnavailable("Studio language settings request failed") from error
        if not isinstance(enabled, bool):
            raise StudioUnavailable("Studio returned an invalid language settings response")
        return enabled
