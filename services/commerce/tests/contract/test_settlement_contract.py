"""Studio → commerce booking settlement (`settleBookingCompensation`) at the HTTP boundary.

Studio's worker sends every field of the contract, including `policyOverride` (FR-056). Commerce
must accept exactly what the contract allows and record the owner's override on the refund.
"""

import asyncio
from functools import cache
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import jsonschema
import pytest
import yaml
from fixtures.commerce_api import commerce_api, headers, key, migrated_url
from referencing import Registry, Resource
from referencing.jsonschema import DRAFT202012
from sqlalchemy import select

from commerce.main import app
from commerce.models import Payment, Refund

OPENAPI_PATH = Path(__file__).parents[4] / "contracts" / "openapi.yaml"
OPENAPI_URI = "urn:iris:openapi"
SETTLEMENT_PATH = "/internal/v1/commerce/booking-settlements"
SCHEMA_POINTER = (
    "/paths/~1internal~1v1~1commerce~1booking-settlements/post/requestBody/content/"
    "application~1json/schema"
)


@cache
def _registry() -> Registry:
    document = yaml.safe_load(OPENAPI_PATH.read_text(encoding="utf-8"))
    return Registry().with_resource(
        OPENAPI_URI, Resource.from_contents(document, default_specification=DRAFT202012)
    )


def assert_settlement_request(body: dict[str, Any]) -> None:
    validator = jsonschema.Draft202012Validator(
        {"$ref": f"{OPENAPI_URI}#{SCHEMA_POINTER}"},
        registry=_registry(),
        format_checker=jsonschema.FormatChecker(),
    )
    errors = [error.message for error in validator.iter_errors(body)]
    assert not errors, errors


@pytest.fixture
def database_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    yield from migrated_url("sqlite", tmp_path, monkeypatch)


def _allow_internal_studio_calls() -> None:
    """Bypass workload-token verification for the Studio-only settlement route."""
    from commerce.api.internal_compensation import router

    for route in router.routes:
        for dependency in route.dependant.dependencies:
            if "require_service" in getattr(dependency.call, "__qualname__", ""):
                app.dependency_overrides[dependency.call] = lambda: None


async def _settled_booking(harness) -> UUID:
    student = uuid4()
    booking = harness.studio.add_booking(student)
    checkout = await harness.client.post(
        "/api/v1/checkouts",
        json={
            "purchaseType": "class_booking",
            "purchaseReference": str(booking),
            "returnUrl": "https://app.example.test/bookings",
        },
        headers=headers(student, key()),
    )
    assert checkout.status_code == 202, checkout.text
    async with harness.sessions() as session:
        payment = await session.get(Payment, UUID(checkout.json()["id"]))
    assert (await harness.webhook("payment.succeeded", payment.provider_payment_id)).status_code
    return booking


@pytest.mark.parametrize("override", [True, False, None])
def test_settlement_accepts_the_contract_and_records_the_override(
    database_url: str, override: bool | None
) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness:
            _allow_internal_studio_calls()
            booking = await _settled_booking(harness)
            body: dict[str, Any] = {
                "bookingId": str(booking),
                "classCancellationId": None,
                "reason": "student_cancellation",
                "compensation": "refund_payment",
                "idempotencyKey": f"cancel:{booking}",
            }
            if override is not None:
                body["policyOverride"] = override
            assert_settlement_request(body)

            response = await harness.client.post(SETTLEMENT_PATH, json=body)
            assert response.status_code == 202, response.text
            async with harness.sessions() as session:
                refund = await session.scalar(select(Refund))
            assert refund is not None
            assert refund.policy_override is bool(override)

    asyncio.run(scenario())


def test_the_contract_and_commerce_refuse_unknown_settlement_fields(database_url: str) -> None:
    body = {
        "bookingId": str(uuid4()),
        "reason": "student_cancellation",
        "compensation": "none",
        "idempotencyKey": "k",
        "surprise": True,
    }
    with pytest.raises(AssertionError):
        assert_settlement_request(body)

    async def scenario() -> None:
        async with commerce_api(database_url) as harness:
            _allow_internal_studio_calls()
            response = await harness.client.post(SETTLEMENT_PATH, json=body)
            assert response.status_code == 422

    asyncio.run(scenario())
