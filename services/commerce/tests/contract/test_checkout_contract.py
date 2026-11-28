"""Commerce responses conform to contracts/openapi.yaml (checkout, passes, apply-pass)."""

import asyncio
from functools import cache
from pathlib import Path
from typing import Any
from uuid import uuid4

import jsonschema
import yaml
from fixtures.commerce_api import commerce_api, headers, key, migrated_url, seed_pass
from referencing import Registry, Resource
from referencing.jsonschema import DRAFT202012

OPENAPI_PATH = Path(__file__).parents[4] / "contracts" / "openapi.yaml"
OPENAPI_URI = "urn:iris:openapi"


@cache
def _registry() -> Registry:
    document = yaml.safe_load(OPENAPI_PATH.read_text(encoding="utf-8"))
    return Registry().with_resource(
        OPENAPI_URI, Resource.from_contents(document, default_specification=DRAFT202012)
    )


def assert_schema(body: Any, schema_name: str) -> None:
    validator = jsonschema.Draft202012Validator(
        {"$ref": f"{OPENAPI_URI}#/components/schemas/{schema_name}"},
        registry=_registry(),
        format_checker=jsonschema.FormatChecker(),
    )
    errors = sorted(validator.iter_errors(body), key=lambda error: error.path)
    assert not errors, [error.message for error in errors]


def test_checkout_pass_and_apply_responses_match_the_contract(tmp_path, monkeypatch) -> None:
    url_iterator = migrated_url("sqlite", tmp_path, monkeypatch)
    url = next(url_iterator)

    async def scenario() -> None:
        async with commerce_api(url) as harness:
            alice = uuid4()
            booking = harness.studio.add_booking(alice)
            checkout = await harness.client.post(
                "/api/v1/checkouts",
                json={
                    "purchaseType": "class_booking",
                    "purchaseReference": str(booking),
                    "returnUrl": "https://app.example.test/bookings",
                },
                headers=headers(alice, key()),
            )
            assert checkout.status_code == 202
            assert_schema(checkout.json(), "Checkout")

            pass_id = await seed_pass(harness.sessions, alice)
            passes = await harness.client.get("/api/v1/passes", headers=headers(alice))
            assert_schema(passes.json(), "StudentPassCollection")

            applied = await harness.client.post(
                f"/api/v1/bookings/{harness.studio.add_booking(alice)}/apply-pass",
                json={"passId": str(pass_id)},
                headers=headers(alice, key()),
            )
            assert applied.status_code == 200
            assert_schema(applied.json(), "Booking")

    try:
        asyncio.run(scenario())
    finally:
        next(url_iterator, None)
