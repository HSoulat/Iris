"""Address search for the map block: a proxy to a Nominatim geocoder (feature 011, R12).

``GET /api/v1/admin/geocode?q=&lang=`` is open to page editors (``MANAGE_OWN_CONTENT`` or
``MANAGE_ALL_CONTENT``). The browser never calls the geocoder itself, so Iris controls the
``User-Agent``, the cache, and the request rate that Nominatim's usage policy requires.

* Settings come from the environment: ``GEOCODER_BASE_URL`` and ``GEOCODER_CONTACT`` (both
  needed, else ``503 geocode.unavailable``) and ``GEOCODER_MIN_INTERVAL_SECONDS`` (default 1).
* Results are cached in memory for 24 hours, keyed on the normalised query and language.
  Cached answers never touch the geocoder and are never rate limited.
* An uncached search arriving less than the minimum interval after this replica's previous
  outbound call is refused with ``429 geocode.rate_limited``; it is not queued. The limit is
  per replica, so the Helm values scale the interval with the replica count.
* The query text is personal data (it can be a home address): it is never logged.
"""

from __future__ import annotations

import logging
import os
import time
from collections.abc import Callable
from importlib import metadata
from typing import Annotated, Any, Literal

import httpx
from fastapi import APIRouter, Depends, Query
from iris_security.authorization import Action
from iris_security.tls import ssl_context

from studio.api.bookings import Session
from studio.api.errors import PlanningProblem
from studio.security.teacher import Teacher, authorize

logger = logging.getLogger(__name__)
router = APIRouter(tags=["Content"])

CACHE_SECONDS = 24 * 60 * 60
MAX_ITEMS = 5
_TIMEOUT_SECONDS = 5.0
_MAX_CACHE_ENTRIES = 1000


def _version() -> str:
    try:
        return metadata.version("iris-studio")
    except metadata.PackageNotFoundError:  # pragma: no cover - not installed
        return "0"


class GeocodeUnavailable(Exception):
    """The geocoder is unconfigured or did not give a usable answer."""


class GeocodeRateLimited(Exception):
    """An uncached search came in before the per-replica minimum interval elapsed."""


class Geocoder:
    """Nominatim client with a 24-hour cache and a per-replica minimum call interval."""

    def __init__(
        self,
        base_url: str | None = None,
        contact: str | None = None,
        min_interval_seconds: float | None = None,
        transport: httpx.AsyncBaseTransport | None = None,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        env = os.environ.get
        self.base_url = (base_url if base_url is not None else env("GEOCODER_BASE_URL", "")).strip()
        self.contact = (contact if contact is not None else env("GEOCODER_CONTACT", "")).strip()
        self.min_interval = (
            min_interval_seconds
            if min_interval_seconds is not None
            else float(env("GEOCODER_MIN_INTERVAL_SECONDS", "1"))
        )
        self.transport = transport
        self.clock = clock
        self._cache: dict[tuple[str, str], tuple[float, list[dict[str, Any]]]] = {}
        self._last_call: float | None = None

    async def search(self, query: str, lang: str | None) -> list[dict[str, Any]]:
        """Up to five ``{label, lat, lon}`` matches; raises the two errors above."""
        key = (" ".join(query.split()).casefold(), lang or "")
        now = self.clock()
        cached = self._cache.get(key)
        if cached is not None and now - cached[0] < CACHE_SECONDS:
            return cached[1]
        if not self.base_url or not self.contact:
            raise GeocodeUnavailable("geocoder is not configured")
        if self._last_call is not None and now - self._last_call < self.min_interval:
            raise GeocodeRateLimited
        self._last_call = now
        items = await self._fetch(query.strip(), lang)
        if len(self._cache) >= _MAX_CACHE_ENTRIES:
            self._cache = {k: v for k, v in self._cache.items() if now - v[0] < CACHE_SECONDS}
            if len(self._cache) >= _MAX_CACHE_ENTRIES:
                self._cache.clear()
        self._cache[key] = (now, items)
        return items

    async def _fetch(self, query: str, lang: str | None) -> list[dict[str, Any]]:
        params = {"q": query, "format": "jsonv2", "limit": str(MAX_ITEMS)}
        if lang:
            params["accept-language"] = lang
        headers = {"User-Agent": f"Iris/{_version()} ({self.contact})"}
        try:
            async with httpx.AsyncClient(
                timeout=_TIMEOUT_SECONDS,
                trust_env=False,
                verify=ssl_context(),
                transport=self.transport,
            ) as client:
                response = await client.get(
                    f"{self.base_url.rstrip('/')}/search", params=params, headers=headers
                )
            response.raise_for_status()
            payload = response.json()
            if not isinstance(payload, list):
                raise ValueError("unexpected geocoder payload")
            return [
                {
                    "label": str(entry["display_name"]),
                    "lat": float(entry["lat"]),
                    "lon": float(entry["lon"]),
                }
                for entry in payload[:MAX_ITEMS]
            ]
        except (httpx.HTTPError, ValueError, KeyError, TypeError) as error:
            # Only the exception type: messages can echo the query.
            extra: dict[str, str | int] = {"exception_type": type(error).__name__}
            if isinstance(error, httpx.HTTPStatusError):
                extra["upstream_status"] = error.response.status_code
            logger.warning("Geocoder call failed", extra=extra)
            raise GeocodeUnavailable("geocoder call failed") from error


_geocoder: Geocoder | None = None


def get_geocoder() -> Geocoder:
    """The process-wide geocoder (its cache and interval are per replica)."""
    global _geocoder
    if _geocoder is None:
        _geocoder = Geocoder()
    return _geocoder


@router.get("/admin/geocode", operation_id="geocodeAddress")
async def geocode_address(
    principal: Teacher,
    session: Session,
    geocoder: Annotated[Geocoder, Depends(get_geocoder)],
    q: Annotated[str, Query(min_length=3, max_length=200)],
    lang: Literal["fr", "en"] | None = None,
) -> dict[str, Any]:
    """Search an address for the map block; page editors only (FR map block, R12)."""
    await authorize(
        session,
        principal,
        own_action=Action.MANAGE_OWN_CONTENT,
        owner_action=Action.MANAGE_ALL_CONTENT,
        author_user_id=principal.user_id,
    )
    try:
        return {"items": await geocoder.search(q, lang)}
    except GeocodeRateLimited:
        raise PlanningProblem(
            429, "geocode.rate_limited", None, "Too many address searches"
        ) from None
    except GeocodeUnavailable:
        raise PlanningProblem(
            503, "geocode.unavailable", None, "Address search is unavailable"
        ) from None
