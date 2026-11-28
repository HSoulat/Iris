"""Stripe adapter behind ``PaymentProvider``.

Uses Stripe-hosted Checkout Sessions, so card data never reaches Iris, and Stripe's REST API
directly through ``httpx`` (no SDK). The Checkout Session ID is the provider payment ID.
Refunds go to the original payment method through the session's PaymentIntent, carrying
Iris's payment-scoped idempotency key. Webhooks are verified with the endpoint's signing
secret and a five-minute timestamp tolerance before anything is parsed, and Stripe events
are reduced to the neutral ``payment.*`` / ``refund.*`` types; anything else becomes
``ignored`` so it is recorded once and changes nothing.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import time
from typing import Any
from uuid import UUID

import httpx

from commerce.providers.payment_provider import (
    CheckoutSession,
    RefundSubmission,
    VerifiedProviderEvent,
    WebhookVerificationError,
)

SIGNATURE_HEADER = "stripe-signature"
_TIMESTAMP_TOLERANCE_SECONDS = 300
_API_BASE = "https://api.stripe.com"
_REFUND_STATUS = {"succeeded": "succeeded", "failed": "failed", "canceled": "failed"}


class StripeError(RuntimeError):
    """Stripe rejected or failed a request; the message never includes keys or card data."""


class StripePaymentProvider:
    """Hosted Checkout, original-method refunds, and signed webhooks for Stripe."""

    name = "stripe"

    def __init__(
        self,
        api_key: str,
        webhook_secret: str,
        *,
        product_name: str = "Iris Yoga",
        api_base: str = _API_BASE,
        http_client: httpx.AsyncClient | None = None,
        environment: str | None = None,
    ) -> None:
        if not api_key.startswith(("sk_", "rk_")):
            raise ValueError("Stripe API key must be a secret or restricted key")
        if not webhook_secret.startswith("whsec_"):
            raise ValueError("Stripe webhook secret must be an endpoint signing secret")
        live = "_live_" in api_key
        if (environment == "production") != live:
            raise RuntimeError("Use live Stripe keys in production and test keys elsewhere")
        self._api_key = api_key
        self._secret = webhook_secret.encode("utf-8")
        self._product_name = product_name
        self._api_base = api_base.rstrip("/")
        self._http = http_client or httpx.AsyncClient(timeout=10)

    async def create_checkout(
        self, *, payment_id: UUID, amount_minor: int, currency: str, return_url: str
    ) -> CheckoutSession:
        session = await self._request(
            "POST",
            "/v1/checkout/sessions",
            data={
                "mode": "payment",
                "line_items[0][quantity]": "1",
                "line_items[0][price_data][currency]": currency.lower(),
                "line_items[0][price_data][unit_amount]": str(amount_minor),
                "line_items[0][price_data][product_data][name]": self._product_name,
                "success_url": return_url,
                "cancel_url": return_url,
                "client_reference_id": str(payment_id),
                "metadata[payment_id]": str(payment_id),
                "payment_intent_data[metadata][payment_id]": str(payment_id),
            },
            idempotency_key=f"iris-checkout-{payment_id}",
        )
        try:
            return CheckoutSession(provider_payment_id=session["id"], redirect_url=session["url"])
        except (KeyError, TypeError):
            raise StripeError("Stripe returned an incomplete checkout session") from None

    async def refund(
        self, *, provider_payment_id: str, amount_minor: int, idempotency_key: str
    ) -> RefundSubmission:
        session = await self._request("GET", f"/v1/checkout/sessions/{provider_payment_id}")
        payment_intent = session.get("payment_intent")
        if isinstance(payment_intent, dict):
            payment_intent = payment_intent.get("id")
        if not isinstance(payment_intent, str):
            raise StripeError("The checkout session has no captured payment to refund")
        refund = await self._request(
            "POST",
            "/v1/refunds",
            data={
                "payment_intent": payment_intent,
                "amount": str(amount_minor),
                "metadata[iris_idempotency_key]": idempotency_key,
            },
            idempotency_key=idempotency_key,
        )
        try:
            return RefundSubmission(
                provider_refund_id=refund["id"],
                status=_REFUND_STATUS.get(refund["status"], "pending"),
            )
        except (KeyError, TypeError):
            raise StripeError("Stripe returned an incomplete refund") from None

    def verify_webhook(self, headers: dict[str, str], body: bytes) -> VerifiedProviderEvent:
        header = headers.get(SIGNATURE_HEADER, "")
        issued: int | None = None
        signatures: list[str] = []
        for item in header.split(","):
            key, _, value = item.strip().partition("=")
            if key == "t":
                try:
                    issued = int(value)
                except ValueError:
                    raise WebhookVerificationError("Malformed signature timestamp") from None
            elif key == "v1" and value:
                signatures.append(value)
        if issued is None or not signatures:
            raise WebhookVerificationError("Missing or malformed signature")
        if abs(time.time() - issued) > _TIMESTAMP_TOLERANCE_SECONDS:
            raise WebhookVerificationError("Signature timestamp outside tolerance")
        expected = hmac.new(self._secret, f"{issued}.".encode() + body, hashlib.sha256).hexdigest()
        if not any(hmac.compare_digest(expected, supplied) for supplied in signatures):
            raise WebhookVerificationError("Signature mismatch")
        try:
            payload = json.loads(body)
            event_id = payload["id"]
            stripe_type = payload["type"]
            obj = payload["data"]["object"]
        except (ValueError, KeyError, TypeError):
            raise WebhookVerificationError("Malformed event payload") from None
        if not isinstance(event_id, str) or not isinstance(stripe_type, str):
            raise WebhookVerificationError("Malformed event payload")
        return _neutral_event(event_id, stripe_type, obj if isinstance(obj, dict) else {})

    async def _request(
        self,
        method: str,
        path: str,
        *,
        data: dict[str, str] | None = None,
        idempotency_key: str | None = None,
    ) -> dict[str, Any]:
        headers = {"Authorization": f"Bearer {self._api_key}"}
        if idempotency_key:
            headers["Idempotency-Key"] = idempotency_key
        try:
            response = await self._http.request(
                method, f"{self._api_base}{path}", data=data, headers=headers
            )
        except httpx.HTTPError:
            raise StripeError("Stripe is unreachable") from None
        if response.status_code >= 400:
            code = _error_code(response)
            raise StripeError(f"Stripe request failed ({response.status_code}, {code})")
        try:
            body = response.json()
        except ValueError:
            raise StripeError("Stripe returned an invalid response") from None
        if not isinstance(body, dict):
            raise StripeError("Stripe returned an invalid response")
        return body


def _neutral_event(event_id: str, stripe_type: str, obj: dict[str, Any]) -> VerifiedProviderEvent:
    """Map a Stripe event onto the neutral types ``apply_provider_event`` understands."""
    object_id = obj.get("id") if isinstance(obj.get("id"), str) else None
    if stripe_type == "checkout.session.completed":
        paid = obj.get("payment_status") in ("paid", "no_payment_required")
        # Delayed methods complete unpaid and report later via async_payment_* events.
        return _event(event_id, "payment.succeeded" if paid else "ignored", payment=object_id)
    if stripe_type == "checkout.session.async_payment_succeeded":
        return _event(event_id, "payment.succeeded", payment=object_id)
    if stripe_type == "checkout.session.async_payment_failed":
        return _event(event_id, "payment.failed", payment=object_id)
    if stripe_type == "checkout.session.expired":
        return _event(event_id, "payment.cancelled", payment=object_id)
    if stripe_type in ("refund.updated", "refund.failed", "refund.created"):
        outcome = _REFUND_STATUS.get(str(obj.get("status")))
        if outcome is None:  # Still pending: wait for the final update.
            return _event(event_id, "ignored")
        return _event(event_id, f"refund.{outcome}", refund=object_id)
    return _event(event_id, "ignored")


def _event(
    event_id: str, event_type: str, *, payment: str | None = None, refund: str | None = None
) -> VerifiedProviderEvent:
    return VerifiedProviderEvent(
        event_id=event_id,
        event_type=event_type,
        provider_payment_id=payment,
        provider_refund_id=refund,
    )


def _error_code(response: httpx.Response) -> str:
    try:
        error = response.json().get("error", {})
        return str(error.get("code") or error.get("type") or "unknown")[:64]
    except (ValueError, AttributeError):
        return "unknown"


def stripe_from_environment() -> StripePaymentProvider:
    """Build from STRIPE_SECRET_KEY / STRIPE_WEBHOOK_SECRET (runtime secrets only)."""
    return StripePaymentProvider(
        os.environ.get("STRIPE_SECRET_KEY", ""),
        os.environ.get("STRIPE_WEBHOOK_SECRET", ""),
        product_name=os.environ.get("STRIPE_PRODUCT_NAME", "Iris Yoga"),
        api_base=os.environ.get("STRIPE_API_BASE", _API_BASE),
        environment=os.environ.get("IRIS_ENV"),
    )
