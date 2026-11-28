"""Commerce's REST client for Studio-owned booking state (never Studio's database)."""

from __future__ import annotations

import time
from dataclasses import dataclass
from typing import Any
from uuid import UUID, uuid4

import httpx
from iris_observability.http import request_context_headers


class StudioUnavailable(Exception):
    """Studio did not answer authoritatively; callers keep work pending for retry."""


PROFILE_CACHE_SECONDS = 60
_profile_cache: dict[int, tuple[float, StudioProfile]] = {}


def clear_profile_cache() -> None:
    """Forget cached studio profiles (tests)."""
    _profile_cache.clear()


@dataclass(frozen=True, slots=True)
class StudioProfile:
    """The studio facts commerce records on each transaction (FR-068)."""

    timezone: str
    currency: str


@dataclass(frozen=True, slots=True)
class BookingQuote:
    """Studio's authoritative booking facts used for checkout and pass eligibility."""

    booking_id: UUID
    student_id: UUID
    status: str
    price_minor: int
    currency: str
    expires_at: str | None
    class_starts_at: str | None
    raw: dict[str, Any]
    class_title: str | None = None  # French title (always set when the class exists)
    class_title_en: str | None = None


class StudioClient:
    """Wrap the authenticated internal client with booking-specific outcomes."""

    def __init__(self, client) -> None:
        self.client = client

    async def get_studio(self) -> StudioProfile:
        """Return the studio time zone and currency, cached for 60 seconds per client.

        Reads studio's public ``GET /api/v1/studio`` (operationId getStudio), which needs no
        workload token. When studio cannot be reached the last known profile is served, however
        old; with none, StudioUnavailable is raised (research §25).
        """
        cache_key = id(self.client)
        now = time.monotonic()
        cached = _profile_cache.get(cache_key)
        if cached is not None and cached[0] > now:
            return cached[1]
        try:
            body = await self._get_public("/api/v1/studio")
            profile = StudioProfile(timezone=str(body["timezone"]), currency=str(body["currency"]))
        except (StudioUnavailable, KeyError, TypeError, ValueError):
            if cached is not None:
                return cached[1]
            raise StudioUnavailable("Studio profile is unavailable") from None
        _profile_cache[cache_key] = (now + PROFILE_CACHE_SECONDS, profile)
        return profile

    async def quote(self, booking_id: UUID) -> BookingQuote | None:
        """Return booking facts, or None when the booking does not exist."""
        response = await self._post(
            f"/internal/v1/studio/bookings/{booking_id}/settlement-quote",
            {},
            operation="studio.bookings.read",
            expected={200, 404},
        )
        if response.status_code == 404:
            return None
        body = response.json()
        title = body.get("classTitle") or {}
        return BookingQuote(
            booking_id=UUID(body["bookingId"]),
            student_id=UUID(body["studentId"]),
            status=body["status"],
            price_minor=int(body["priceMinor"]),
            currency=body["currency"],
            expires_at=body.get("expiresAt"),
            class_starts_at=body.get("classStartsAt"),
            raw=body,
            class_title=title.get("fr") or None,
            class_title_en=title.get("en") or None,
        )

    async def confirm(
        self, booking_id: UUID, *, settlement_type: str, reference: UUID, idempotency_key: str
    ) -> dict[str, Any] | None:
        """Return the confirmed booking, or None when Studio rejects (409) the settlement."""
        response = await self._post(
            f"/internal/v1/studio/bookings/{booking_id}/confirm",
            {
                "idempotencyKey": idempotency_key,
                "settlementType": settlement_type,
                "settlementReference": str(reference),
            },
            operation="studio.bookings.confirm",
            expected={200, 409},
        )
        return response.json() if response.status_code == 200 else None

    async def expire(self, booking_id: UUID, *, reason: str, idempotency_key: str) -> None:
        """Release a pending reservation; already-terminal bookings are not an error."""
        await self._post(
            f"/internal/v1/studio/bookings/{booking_id}/expire",
            {"idempotencyKey": idempotency_key, "reason": reason},
            operation="studio.bookings.expire",
            expected={200, 409},
        )

    async def _get_public(self, path: str) -> Any:
        """GET an unauthenticated public Studio route on the configured Studio origin."""
        if self.client is None:
            raise StudioUnavailable("Studio internal client is not configured")
        try:
            response = await self.client.http_client.get(
                f"{self.client.base_url}{path}",
                headers=request_context_headers(str(uuid4())),
            )
            response.raise_for_status()
            return response.json()
        except (httpx.HTTPError, AttributeError, ValueError) as error:
            raise StudioUnavailable("Studio request failed") from error

    async def _post(
        self, path: str, payload: dict[str, object], *, operation: str, expected: set[int]
    ) -> httpx.Response:
        if self.client is None:
            raise StudioUnavailable("Studio internal client is not configured")
        try:
            return await self.client.post_json(
                path, payload, operation=operation, expected_statuses=expected
            )
        except (httpx.HTTPError, RuntimeError, ValueError) as error:
            raise StudioUnavailable("Studio request failed") from error
