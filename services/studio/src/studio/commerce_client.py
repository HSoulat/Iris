"""Studio's REST client for Commerce facts (never Commerce's database)."""

from __future__ import annotations

from uuid import uuid4

import httpx
from fastapi import Request
from iris_observability.http import request_context_headers

PAYMENT_FACTS_PATH = "/internal/v1/commerce/payment-facts"
PAYMENT_FACTS_OPERATION = "commerce.payment_facts.read"


class CommerceUnavailable(Exception):
    """Commerce did not answer authoritatively; callers fail closed."""


class CommerceFacts:
    """Ask Commerce questions over the authenticated internal client."""

    def __init__(self, client) -> None:
        self.client = client

    async def payment_facts(self) -> bool:
        """Whether Commerce holds any payment; raises CommerceUnavailable on any other outcome."""
        if self.client is None:
            raise CommerceUnavailable("Commerce internal client is not configured")
        try:
            token = await self.client.token_provider.get_access_token(
                self.client.audience, PAYMENT_FACTS_OPERATION
            )
            headers = request_context_headers(str(uuid4()))
            headers["Authorization"] = f"Bearer {token}"
            response = await self.client.http_client.get(
                f"{self.client.base_url}{PAYMENT_FACTS_PATH}", headers=headers
            )
            response.raise_for_status()
            payload = response.json()
        except (httpx.HTTPError, AttributeError, ValueError) as error:
            raise CommerceUnavailable("Commerce payment facts request failed") from error
        has_payments = payload.get("hasPayments") if isinstance(payload, dict) else None
        if not isinstance(has_payments, bool):
            raise CommerceUnavailable("Commerce returned an invalid payment facts response")
        return has_payments


def get_commerce_facts(request: Request) -> CommerceFacts:
    """Provide the configured Commerce client to the studio settings route."""
    return CommerceFacts(getattr(request.app.state, "commerce_client", None))
