"""Stripe adapter contract: requests Iris sends, webhook verification, and event mapping.

Payloads follow Stripe's documented Checkout Session, Refund, and Event shapes; HTTP goes
through ``httpx.MockTransport`` so no network or Stripe account is needed.
"""

import asyncio
import hashlib
import hmac
import json
import time
from pathlib import Path
from urllib.parse import parse_qs
from uuid import uuid4

import httpx
import pytest
from fixtures.commerce_api import commerce_api, headers, key, migrated_url

from commerce.providers.payment_provider import WebhookVerificationError
from commerce.providers.stripe_provider import StripeError, StripePaymentProvider

SECRET = "whsec_test_" + "s" * 32
API_KEY = "rk_test_" + "k" * 24


class FakeStripe:
    """Records requests and answers like Stripe's REST API."""

    def __init__(self, refund_status: str = "pending") -> None:
        self.requests: list[httpx.Request] = []
        self.refund_status = refund_status

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        path = request.url.path
        if request.method == "POST" and path == "/v1/checkout/sessions":
            return httpx.Response(
                200,
                json={
                    "id": "cs_test_a1",
                    "object": "checkout.session",
                    "url": "https://checkout.stripe.com/c/pay/cs_test_a1",
                    "payment_status": "unpaid",
                },
            )
        if request.method == "GET" and path == "/v1/checkout/sessions/cs_test_a1":
            return httpx.Response(200, json={"id": "cs_test_a1", "payment_intent": "pi_test_9"})
        if request.method == "POST" and path == "/v1/refunds":
            return httpx.Response(
                200, json={"id": "re_test_7", "object": "refund", "status": self.refund_status}
            )
        return httpx.Response(
            400, json={"error": {"type": "invalid_request_error", "code": "resource_missing"}}
        )


def provider(fake: FakeStripe) -> StripePaymentProvider:
    return StripePaymentProvider(
        API_KEY,
        SECRET,
        http_client=httpx.AsyncClient(transport=httpx.MockTransport(fake.handler)),
    )


def signed(payload: dict, secret: str = SECRET, at: int | None = None) -> tuple[bytes, str]:
    body = json.dumps(payload).encode()
    issued = int(time.time()) if at is None else at
    mac = hmac.new(secret.encode(), f"{issued}.".encode() + body, hashlib.sha256).hexdigest()
    return body, f"t={issued},v1={mac}"


def event(stripe_type: str, obj: dict) -> dict:
    return {
        "id": f"evt_{uuid4().hex[:12]}",
        "object": "event",
        "type": stripe_type,
        "data": {"object": obj},
    }


def test_keys_must_match_the_environment() -> None:
    with pytest.raises(ValueError):
        StripePaymentProvider("pk_test_public", SECRET)
    with pytest.raises(ValueError):
        StripePaymentProvider(API_KEY, "not-a-signing-secret")
    with pytest.raises(RuntimeError):
        StripePaymentProvider(API_KEY, SECRET, environment="production")
    with pytest.raises(RuntimeError):
        StripePaymentProvider("rk_live_" + "k" * 24, SECRET, environment="staging")


def test_checkout_uses_hosted_session_with_payment_scoped_idempotency() -> None:
    async def scenario() -> None:
        fake = FakeStripe()
        payment_id = uuid4()
        checkout = await provider(fake).create_checkout(
            payment_id=payment_id,
            amount_minor=1750,
            currency="EUR",
            return_url="https://iris.example.test/book/x/return",
        )
        assert checkout.provider_payment_id == "cs_test_a1"
        assert checkout.redirect_url.startswith("https://checkout.stripe.com/")
        [request] = fake.requests
        assert request.headers["Authorization"] == f"Bearer {API_KEY}"
        assert request.headers["Idempotency-Key"] == f"iris-checkout-{payment_id}"
        form = {k: v[0] for k, v in parse_qs(request.content.decode()).items()}
        assert form["mode"] == "payment"
        assert form["line_items[0][price_data][currency]"] == "eur"
        assert form["line_items[0][price_data][unit_amount]"] == "1750"
        assert form["client_reference_id"] == str(payment_id)
        assert form["success_url"] == form["cancel_url"]

    asyncio.run(scenario())


def test_refund_targets_the_sessions_payment_intent_with_the_iris_key() -> None:
    async def scenario() -> None:
        fake = FakeStripe(refund_status="succeeded")
        submission = await provider(fake).refund(
            provider_payment_id="cs_test_a1", amount_minor=1750, idempotency_key="refund:pay:1"
        )
        assert (submission.provider_refund_id, submission.status) == ("re_test_7", "succeeded")
        refund_request = fake.requests[-1]
        assert refund_request.headers["Idempotency-Key"] == "refund:pay:1"
        form = {k: v[0] for k, v in parse_qs(refund_request.content.decode()).items()}
        assert (form["payment_intent"], form["amount"]) == ("pi_test_9", "1750")

        with pytest.raises(StripeError) as error:
            await provider(fake).refund(
                provider_payment_id="cs_missing", amount_minor=1, idempotency_key="k"
            )
        assert API_KEY not in str(error.value)

    asyncio.run(scenario())


@pytest.mark.parametrize(
    ("stripe_type", "obj", "expected"),
    [
        (
            "checkout.session.completed",
            {"id": "cs_1", "payment_status": "paid"},
            ("payment.succeeded", "cs_1", None),
        ),
        (
            "checkout.session.completed",
            {"id": "cs_1", "payment_status": "unpaid"},
            ("ignored", "cs_1", None),
        ),
        (
            "checkout.session.async_payment_succeeded",
            {"id": "cs_1"},
            ("payment.succeeded", "cs_1", None),
        ),
        ("checkout.session.async_payment_failed", {"id": "cs_1"}, ("payment.failed", "cs_1", None)),
        ("checkout.session.expired", {"id": "cs_1"}, ("payment.cancelled", "cs_1", None)),
        (
            "refund.updated",
            {"id": "re_1", "status": "succeeded"},
            ("refund.succeeded", None, "re_1"),
        ),
        ("refund.failed", {"id": "re_1", "status": "failed"}, ("refund.failed", None, "re_1")),
        ("refund.updated", {"id": "re_1", "status": "pending"}, ("ignored", None, None)),
        ("customer.created", {"id": "cus_1"}, ("ignored", None, None)),
    ],
)
def test_stripe_events_map_to_neutral_events(stripe_type, obj, expected) -> None:
    body, signature = signed(event(stripe_type, obj))
    verified = provider(FakeStripe()).verify_webhook({"stripe-signature": signature}, body)
    assert (
        verified.event_type,
        verified.provider_payment_id,
        verified.provider_refund_id,
    ) == expected


def test_webhook_signature_and_replay_window_are_enforced() -> None:
    adapter = provider(FakeStripe())
    payload = event("checkout.session.completed", {"id": "cs_1", "payment_status": "paid"})
    body, good = signed(payload)
    _, wrong_secret = signed(payload, secret="whsec_other_" + "x" * 30)
    _, stale = signed(payload, at=int(time.time()) - 600)
    for header in (wrong_secret, stale, "", "t=abc,v1=00"):
        with pytest.raises(WebhookVerificationError):
            adapter.verify_webhook({"stripe-signature": header}, body)
    with pytest.raises(WebhookVerificationError):
        adapter.verify_webhook({"stripe-signature": good}, body + b" ")
    # Stripe may send several v1 signatures during secret rotation; one match suffices.
    rotated = good.replace(",v1=", ",v1=" + "0" * 64 + ",v1=")
    assert adapter.verify_webhook({"stripe-signature": rotated}, body).event_type == (
        "payment.succeeded"
    )


@pytest.fixture
def database_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    yield from migrated_url("sqlite", tmp_path, monkeypatch)


def test_paid_checkout_session_confirms_the_payment_once(database_url: str) -> None:
    """End to end through the webhook route: checkout, signed completion, replay."""

    async def scenario() -> None:
        async with commerce_api(database_url, provider=provider(FakeStripe())) as harness:
            student = uuid4()
            booking = harness.studio.add_booking(student, price_minor=1500)
            checkout = await harness.client.post(
                "/api/v1/checkouts",
                json={
                    "purchaseType": "class_booking",
                    "purchaseReference": str(booking),
                    "returnUrl": "https://iris.example.test/b",
                },
                headers=headers(student, key()),
            )
            assert checkout.status_code < 300, checkout.text
            assert checkout.json()["providerRedirectUrl"].startswith("https://checkout.stripe.com/")

            body, signature = signed(
                event("checkout.session.completed", {"id": "cs_test_a1", "payment_status": "paid"})
            )
            first = await harness.client.post(
                "/api/v1/provider-webhooks/stripe",
                content=body,
                headers={"Stripe-Signature": signature},
            )
            replay = await harness.client.post(
                "/api/v1/provider-webhooks/stripe",
                content=body,
                headers={"Stripe-Signature": signature},
            )
            assert (first.status_code, replay.status_code) == (202, 409)
            status = await harness.client.get(
                f"/api/v1/checkouts/{checkout.json()['id']}", headers=headers(student)
            )
            assert status.json()["status"] == "confirmed"
            forged = await harness.client.post(
                "/api/v1/provider-webhooks/stripe",
                content=body,
                headers={"Stripe-Signature": "t=1,v1=00"},
            )
            assert forged.status_code == 401

    asyncio.run(scenario())
