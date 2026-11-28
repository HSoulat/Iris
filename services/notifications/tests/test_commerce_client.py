"""Notifications' refund client against the OpenAPI contract: the request path it builds and
the response it accepts are checked against the operation's schema."""

import asyncio
import re
from datetime import datetime
from functools import cache
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
import yaml

from notifications.commerce_client import REFUND_OPERATION, CommerceRefunds, CommerceUnavailable

OPENAPI_PATH = Path(__file__).parents[3] / "contracts" / "openapi.yaml"
TEMPLATE = "/internal/v1/commerce/refunds/{refundId}"
_TYPES = {"string": str, "integer": int, "boolean": bool, "object": dict}


@cache
def _document() -> dict[str, Any]:
    return yaml.safe_load(OPENAPI_PATH.read_text(encoding="utf-8"))


def _errors(schema: dict[str, Any], value: Any, where: str = "$") -> list[str]:
    """Check the subset of JSON Schema the refund operation uses (no jsonschema dependency)."""
    if value is None:
        return [] if schema.get("nullable") else [f"{where}: null not allowed"]
    expected = _TYPES[schema["type"]]
    if not isinstance(value, expected) or (expected is int and isinstance(value, bool)):
        return [f"{where}: expected {schema['type']}"]
    found: list[str] = []
    if "enum" in schema and value not in schema["enum"]:
        found.append(f"{where}: not in enum")
    if "minimum" in schema and value < schema["minimum"]:
        found.append(f"{where}: below minimum")
    if "pattern" in schema and not re.search(schema["pattern"], value):
        found.append(f"{where}: pattern")
    if schema.get("format") == "uuid":
        try:
            UUID(value)
        except ValueError:
            found.append(f"{where}: not a uuid")
    if schema.get("format") == "date-time":
        try:
            datetime.fromisoformat(value.replace("Z", "+00:00"))
        except ValueError:
            found.append(f"{where}: not a date-time")
    if schema["type"] == "object":
        found += [
            f"{where}.{name}: required" for name in schema.get("required", []) if name not in value
        ]
        for name, sub in schema.get("properties", {}).items():
            if name in value:
                found += _errors(sub, value[name], f"{where}.{name}")
    return found


def _assert_response(status: int, body: Any) -> None:
    operation = _document()["paths"][TEMPLATE]["get"]
    assert operation["operationId"] == "getInternalRefund"
    schema = operation["responses"][str(status)]["content"]["application/json"]["schema"]
    assert not _errors(schema, body)


class _Tokens:
    def __init__(self) -> None:
        self.requested: list[tuple[str, str]] = []

    async def get_access_token(self, audience: str, operation: str) -> str:
        self.requested.append((audience, operation))
        return "fake-token"


def _client(handler) -> tuple[CommerceRefunds, _Tokens, list[httpx.Request]]:
    seen: list[httpx.Request] = []

    def record(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return handler(request)

    tokens = _Tokens()
    internal = SimpleNamespace(
        token_provider=tokens,
        audience="commerce-internal",
        base_url="https://commerce.internal",
        http_client=httpx.AsyncClient(transport=httpx.MockTransport(record)),
    )
    return CommerceRefunds(internal), tokens, seen


def test_get_refund_sends_the_contract_request_and_accepts_the_contract_response() -> None:
    refund_id, student = uuid4(), uuid4()
    body = {
        "refundId": str(refund_id),
        "paymentId": str(uuid4()),
        "studentId": str(student),
        "status": "succeeded",
        "amountMinor": 1250,
        "currency": "EUR",
        "completedAt": "2026-10-18T09:30:00Z",
    }
    _assert_response(200, body)
    refunds, tokens, seen = _client(lambda _request: httpx.Response(200, json=body))

    # The contract shape is strict: a bad status is rejected by the schema check itself.
    assert _errors(
        _document()["paths"][TEMPLATE]["get"]["responses"]["200"]["content"]["application/json"][
            "schema"
        ],
        {**body, "status": "bogus"},
    )
    state = asyncio.run(refunds.get_refund(refund_id))

    assert state is not None
    assert (state.status, state.amount_minor, state.currency) == ("succeeded", 1250, "EUR")
    assert state.student_id == student
    assert tokens.requested == [("commerce-internal", REFUND_OPERATION)]
    assert seen[0].method == "GET"
    assert str(seen[0].url) == f"https://commerce.internal/internal/v1/commerce/refunds/{refund_id}"
    assert seen[0].headers["authorization"] == "Bearer fake-token"


def test_unknown_refund_is_none_and_other_failures_are_unavailable() -> None:
    refund_id = uuid4()
    missing, _, _ = _client(lambda _r: httpx.Response(404, json={"title": "Not found"}))
    assert asyncio.run(missing.get_refund(refund_id)) is None
    for response in (
        httpx.Response(503),
        httpx.Response(403, json={}),
        httpx.Response(200, json={"status": "succeeded"}),
        httpx.Response(200, text="not json"),
    ):
        refunds, _, _ = _client(lambda _r, response=response: response)
        with pytest.raises(CommerceUnavailable):
            asyncio.run(refunds.get_refund(refund_id))
    unconfigured = CommerceRefunds(None)
    with pytest.raises(CommerceUnavailable):
        asyncio.run(unconfigured.get_refund(refund_id))
