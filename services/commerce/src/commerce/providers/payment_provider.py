"""Provider-neutral payment interface, the sandbox adapter, and adapter selection.

Stripe is the selected provider; its adapter lives
in ``stripe_provider``. The sandbox adapter verifies HMAC-signed webhooks with a timestamp
tolerance, and refuses to run when IRIS_ENV is production.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import time
from dataclasses import dataclass
from typing import Protocol
from urllib.parse import urlencode, urlsplit
from uuid import UUID, uuid4

SIGNATURE_HEADER = "provider-signature"
_TIMESTAMP_TOLERANCE_SECONDS = 300


class WebhookVerificationError(Exception):
    """Signature, timestamp, or payload verification failed; nothing was processed."""


@dataclass(frozen=True, slots=True)
class CheckoutSession:
    """Provider references for a newly created checkout."""

    provider_payment_id: str
    redirect_url: str


@dataclass(frozen=True, slots=True)
class RefundSubmission:
    """Provider acknowledgement of a refund request."""

    provider_refund_id: str
    status: str  # pending | succeeded | failed


@dataclass(frozen=True, slots=True)
class VerifiedProviderEvent:
    """A verified provider event reduced to the fields Commerce acts on."""

    event_id: str
    event_type: str  # payment.succeeded | payment.failed | payment.cancelled | refund.*
    provider_payment_id: str | None
    provider_refund_id: str | None


class PaymentProvider(Protocol):
    """Operations every payment adapter must implement."""

    name: str

    async def create_checkout(
        self, *, payment_id: UUID, amount_minor: int, currency: str, return_url: str
    ) -> CheckoutSession:
        """Create a hosted checkout; Commerce never handles card data."""

    async def refund(
        self, *, provider_payment_id: str, amount_minor: int, idempotency_key: str
    ) -> RefundSubmission:
        """Refund to the original method; the key makes provider retries safe."""

    def verify_webhook(self, headers: dict[str, str], body: bytes) -> VerifiedProviderEvent:
        """Verify signature and replay window before any payload is trusted."""


class SandboxPaymentProvider:
    """Deterministic non-production adapter with HMAC-SHA256 webhook signatures."""

    name = "sandbox"

    def __init__(self, webhook_secret: str, checkout_base_url: str) -> None:
        if os.environ.get("IRIS_ENV") == "production":
            raise RuntimeError("The sandbox payment provider cannot run in production")
        if len(webhook_secret) < 32:
            raise ValueError("Sandbox webhook secret must be at least 32 characters")
        if urlsplit(checkout_base_url).scheme not in {"https", "http"}:
            raise ValueError("Sandbox checkout URL must be an HTTP(S) URL")
        self._secret = webhook_secret.encode("utf-8")
        self.checkout_base_url = checkout_base_url.rstrip("/")

    async def create_checkout(
        self, *, payment_id: UUID, amount_minor: int, currency: str, return_url: str
    ) -> CheckoutSession:
        provider_payment_id = f"sbx_pay_{payment_id.hex}"
        query = urlencode(
            {
                "payment": provider_payment_id,
                "amount": amount_minor,
                "currency": currency,
                "return": return_url,
            }
        )
        return CheckoutSession(provider_payment_id, f"{self.checkout_base_url}/checkout?{query}")

    async def refund(
        self, *, provider_payment_id: str, amount_minor: int, idempotency_key: str
    ) -> RefundSubmission:
        digest = hashlib.sha256(idempotency_key.encode("utf-8")).hexdigest()[:24]
        return RefundSubmission(f"sbx_ref_{digest}", "succeeded")

    def sign(self, body: bytes, timestamp: int | None = None) -> str:
        """Produce a signature header value (used by the sandbox checkout page and tests)."""
        issued = int(time.time()) if timestamp is None else timestamp
        mac = hmac.new(self._secret, f"{issued}.".encode() + body, hashlib.sha256).hexdigest()
        return f"t={issued},v1={mac}"

    def verify_webhook(self, headers: dict[str, str], body: bytes) -> VerifiedProviderEvent:
        header = headers.get(SIGNATURE_HEADER, "")
        parts = dict(
            item.split("=", 1) for item in header.split(",") if "=" in item and item.strip()
        )
        try:
            issued = int(parts["t"])
            supplied = parts["v1"]
        except (KeyError, ValueError):
            raise WebhookVerificationError("Missing or malformed signature") from None
        if abs(time.time() - issued) > _TIMESTAMP_TOLERANCE_SECONDS:
            raise WebhookVerificationError("Signature timestamp outside tolerance")
        expected = hmac.new(self._secret, f"{issued}.".encode() + body, hashlib.sha256).hexdigest()
        if not hmac.compare_digest(expected, supplied):
            raise WebhookVerificationError("Signature mismatch")
        try:
            payload = json.loads(body)
            event_id = payload["id"]
            event_type = payload["type"]
            data = payload.get("data", {})
        except (ValueError, KeyError, TypeError):
            raise WebhookVerificationError("Malformed event payload") from None
        if not isinstance(event_id, str) or not isinstance(event_type, str):
            raise WebhookVerificationError("Malformed event payload")
        return VerifiedProviderEvent(
            event_id=event_id,
            event_type=event_type,
            provider_payment_id=data.get("payment") if isinstance(data, dict) else None,
            provider_refund_id=data.get("refund") if isinstance(data, dict) else None,
        )


def provider_from_environment() -> PaymentProvider | None:
    """Return the configured adapter; None keeps checkout and webhooks failing closed."""
    selected = os.environ.get("PAYMENT_PROVIDER")
    if selected == "sandbox":
        return SandboxPaymentProvider(
            os.environ.get("SANDBOX_PAYMENT_WEBHOOK_SECRET", ""),
            os.environ.get("SANDBOX_CHECKOUT_BASE_URL", "http://localhost:8081"),
        )
    if selected == "stripe":
        from commerce.providers.stripe_provider import stripe_from_environment

        return stripe_from_environment()
    if selected:
        raise RuntimeError(
            f"Payment provider '{selected}' has no approved adapter; see provider decisions"
        )
    return None


def new_event_id() -> str:
    """Sandbox event IDs for locally generated provider events."""
    return f"sbx_evt_{uuid4().hex}"
