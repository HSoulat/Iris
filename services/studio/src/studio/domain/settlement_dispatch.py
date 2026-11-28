"""Deliver committed compensation requests to Commerce with bounded retries."""

from __future__ import annotations

import logging
from datetime import UTC, datetime, timedelta

import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from studio.models import SettlementRequest

logger = logging.getLogger(__name__)
SETTLEMENT_PATH = "/internal/v1/commerce/booking-settlements"
SETTLEMENT_OPERATION = "commerce.booking_settlements.create"
_BASE_DELAY = timedelta(seconds=2)
_MAX_DELAY = timedelta(minutes=15)
_MAX_ATTEMPTS = 12


async def dispatch_due(session: AsyncSession, client, *, limit: int = 50) -> int:
    """Send due requests; 202 accepts, 409 marks failed for owner support, else retry."""
    now = datetime.now(UTC)
    due = await session.scalars(
        select(SettlementRequest)
        .where(SettlementRequest.status == "pending", SettlementRequest.next_attempt_at <= now)
        .order_by(SettlementRequest.next_attempt_at)
        .limit(limit)
        .with_for_update(skip_locked=True)
    )
    sent = 0
    for request in due:
        payload = {
            "bookingId": str(request.booking_id),
            "classCancellationId": (
                str(request.class_cancellation_id) if request.class_cancellation_id else None
            ),
            "reason": request.reason,
            "compensation": request.compensation,
            "idempotencyKey": request.idempotency_key,
            "policyOverride": request.policy_override,
        }
        request.attempts += 1
        try:
            await client.post_json(
                SETTLEMENT_PATH,
                payload,
                operation=SETTLEMENT_OPERATION,
                expected_statuses={202},
            )
        except httpx.HTTPStatusError as error:
            if error.response.status_code == 409:
                request.status = "failed"
                request.last_error_code = "settlement_conflict"
            else:
                _schedule_retry(request, now, f"http_{error.response.status_code}")
        except (httpx.HTTPError, ValueError, RuntimeError):
            _schedule_retry(request, now, "transport_error")
        else:
            request.status = "accepted"
            request.last_error_code = None
            sent += 1
    await session.commit()
    return sent


def _schedule_retry(request: SettlementRequest, now: datetime, code: str) -> None:
    request.last_error_code = code
    if request.attempts >= _MAX_ATTEMPTS:
        request.status = "failed"
        logger.error("Settlement request dead-lettered", extra={"error_code": code})
        return
    delay = min(_BASE_DELAY * (2 ** (request.attempts - 1)), _MAX_DELAY)
    request.next_attempt_at = now + delay
