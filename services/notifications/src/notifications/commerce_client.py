"""Notifications' REST client for commerce-owned refund state (never commerce's database).

A refund event is only a change hint, so the refund email is decided from this read.
"""

from __future__ import annotations

from dataclasses import dataclass
from uuid import UUID, uuid4

import httpx
from iris_observability.http import request_context_headers

REFUND_OPERATION = "commerce.refund.read"
_STATUSES = frozenset({"pending", "succeeded", "failed"})


class CommerceUnavailable(Exception):
    """Commerce did not answer authoritatively; the caller retries later."""


@dataclass(frozen=True, slots=True)
class RefundState:
    """The fields of one refund that the refund email needs."""

    refund_id: UUID
    student_id: UUID
    status: str
    amount_minor: int
    currency: str


class CommerceRefunds:
    """Read refunds over the authenticated internal client."""

    def __init__(self, client) -> None:
        self.client = client

    async def get_refund(self, refund_id: UUID) -> RefundState | None:
        """Return the refund, or None when commerce does not know it (404).

        Raises CommerceUnavailable for any other outcome so callers retry rather than drop.
        """
        if self.client is None:
            raise CommerceUnavailable("Commerce internal client is not configured")
        try:
            token = await self.client.token_provider.get_access_token(
                self.client.audience, REFUND_OPERATION
            )
            headers = request_context_headers(str(uuid4()))
            headers["Authorization"] = f"Bearer {token}"
            response = await self.client.http_client.get(
                f"{self.client.base_url}/internal/v1/commerce/refunds/{refund_id}",
                headers=headers,
            )
            if response.status_code == 404:
                return None
            response.raise_for_status()
            payload = response.json()
            state = RefundState(
                refund_id=UUID(payload["refundId"]),
                student_id=UUID(payload["studentId"]),
                status=str(payload["status"]),
                amount_minor=int(payload["amountMinor"]),
                currency=str(payload["currency"]),
            )
        except (httpx.HTTPError, AttributeError, ValueError, KeyError, TypeError) as error:
            raise CommerceUnavailable("Commerce refund request failed") from error
        if state.status not in _STATUSES or state.amount_minor <= 0:
            raise CommerceUnavailable("Commerce returned an invalid refund response")
        return state
