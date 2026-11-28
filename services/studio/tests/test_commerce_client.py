"""Studio's payment-facts client sends the scoped GET and accepts the contract response."""

import asyncio
from functools import cache
from pathlib import Path
from typing import Any

import httpx
import jsonschema
import pytest
import yaml
from referencing import Registry, Resource
from referencing.jsonschema import DRAFT202012

from studio.commerce_client import CommerceFacts, CommerceUnavailable

OPENAPI_PATH = Path(__file__).parents[3] / "contracts" / "openapi.yaml"
OPERATION_PATH = "/internal/v1/commerce/payment-facts"


@cache
def _openapi() -> dict[str, Any]:
    return yaml.safe_load(OPENAPI_PATH.read_text(encoding="utf-8"))


def _assert_matches_contract_response(body: Any) -> None:
    uri = "urn:iris:openapi"
    pointer = (
        "/paths/~1internal~1v1~1commerce~1payment-facts/get/responses/200/content/"
        "application~1json/schema"
    )
    registry = Registry().with_resource(
        uri, Resource.from_contents(_openapi(), default_specification=DRAFT202012)
    )
    validator = jsonschema.Draft202012Validator({"$ref": f"{uri}#{pointer}"}, registry=registry)
    errors = [error.message for error in validator.iter_errors(body)]
    assert not errors, errors


class _Tokens:
    def __init__(self) -> None:
        self.requested: list[tuple[str, str]] = []

    async def get_access_token(self, audience: str, operation: str) -> str:
        self.requested.append((audience, operation))
        return "fake-token"


class _Internal:
    def __init__(self, handler) -> None:
        self.token_provider = _Tokens()
        self.audience = "commerce"
        self.base_url = "https://commerce.test"
        self.http_client = httpx.AsyncClient(transport=httpx.MockTransport(handler))


def test_payment_facts_request_and_response_match_the_contract() -> None:
    seen: list[httpx.Request] = []

    async def respond(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        body = {"hasPayments": True}
        _assert_matches_contract_response(body)
        return httpx.Response(200, json=body)

    async def scenario() -> None:
        internal = _Internal(respond)
        assert await CommerceFacts(internal).payment_facts() is True
        [request] = seen
        assert request.method == "GET"
        assert request.url.path == OPERATION_PATH
        assert "get" in _openapi()["paths"][OPERATION_PATH]
        assert request.headers["authorization"] == "Bearer fake-token"
        assert internal.token_provider.requested == [("commerce", "commerce.payment_facts.read")]

    asyncio.run(scenario())


@pytest.mark.parametrize(
    "outcome",
    [
        httpx.Response(401),
        httpx.Response(403),
        httpx.Response(503),
        httpx.Response(200, json={"hasPayments": "yes"}),
        httpx.Response(200, json=["x"]),
        httpx.ConnectError("down"),
    ],
)
def test_payment_facts_fail_closed(outcome) -> None:
    async def respond(request: httpx.Request) -> httpx.Response:
        if isinstance(outcome, Exception):
            raise outcome
        return outcome

    async def scenario() -> None:
        with pytest.raises(CommerceUnavailable):
            await CommerceFacts(_Internal(respond)).payment_facts()
        with pytest.raises(CommerceUnavailable):
            await CommerceFacts(None).payment_facts()

    asyncio.run(scenario())
