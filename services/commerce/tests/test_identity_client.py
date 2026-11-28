"""Commerce's identity client against the merged OpenAPI contract (research §30): every request
it sends and every response it accepts is validated against the operation's schema. The
cluster check (T148) proves the real exchange."""

import asyncio
from dataclasses import dataclass, field
from functools import cache
from pathlib import Path
from typing import Any
from uuid import uuid4

import httpx
import jsonschema
import pytest
import yaml
from referencing import Registry, Resource
from referencing.jsonschema import DRAFT202012

from commerce.identity_client import AuditUnavailable, IdentityClient, IdentityUnavailable

OPENAPI_PATH = Path(__file__).parents[3] / "contracts" / "openapi.yaml"
URI = "urn:iris:openapi"


@cache
def _document() -> dict[str, Any]:
    return yaml.safe_load(OPENAPI_PATH.read_text(encoding="utf-8"))


def _pointer(operation_id: str) -> tuple[str, str]:
    for path, item in _document()["paths"].items():
        for method, operation in item.items():
            if isinstance(operation, dict) and operation.get("operationId") == operation_id:
                return path.replace("~", "~0").replace("/", "~1"), method
    raise KeyError(operation_id)


def _validate(body: Any, pointer: str) -> None:
    registry = Registry().with_resource(
        URI, Resource.from_contents(_document(), default_specification=DRAFT202012)
    )
    validator = jsonschema.Draft202012Validator(
        {"$ref": f"{URI}#{pointer}"}, registry=registry, format_checker=jsonschema.FormatChecker()
    )
    errors = [error.message for error in validator.iter_errors(body)]
    assert not errors, errors


def assert_request(operation_id: str, body: Any) -> None:
    path, method = _pointer(operation_id)
    _validate(body, f"/paths/{path}/{method}/requestBody/content/application~1json/schema")


def assert_response(operation_id: str, status: int, body: Any) -> None:
    path, method = _pointer(operation_id)
    _validate(body, f"/paths/{path}/{method}/responses/{status}/content/application~1json/schema")


@dataclass
class FakeInternalClient:
    """Stands in for AuthenticatedServiceClient and records what commerce sends."""

    responses: list[httpx.Response | Exception]
    sent: list[dict[str, Any]] = field(default_factory=list)

    async def post_json(self, path, payload, *, operation, expected_statuses, request_id=None):
        self.sent.append(
            {"path": path, "payload": payload, "operation": operation, "request_id": request_id}
        )
        response = self.responses.pop(0)
        if isinstance(response, Exception):
            raise response
        if response.status_code not in expected_statuses:
            raise httpx.HTTPStatusError("unexpected", request=None, response=response)
        return response


def test_lookup_profiles_sends_and_accepts_contract_shapes() -> None:
    ana, ben = uuid4(), uuid4()
    body = {
        "items": [
            {
                "id": str(ana),
                "displayName": "Ana",
                "email": "ana@iris.test",
                "preferredLanguage": "fr",
            },
            {
                "id": str(ben),
                "displayName": "Ben",
                "email": "ben@iris.test",
                "preferredLanguage": "en",
            },
        ]
    }
    assert_response("lookupRosterProfiles", 200, body)
    fake = FakeInternalClient([httpx.Response(200, json=body)])

    profiles = asyncio.run(IdentityClient(fake).lookup_profiles({ben, ana}))

    assert {
        key: (p.display_name, p.email, p.preferred_language) for key, p in profiles.items()
    } == {
        ana: ("Ana", "ana@iris.test", "fr"),
        ben: ("Ben", "ben@iris.test", "en"),
    }
    [sent] = fake.sent
    assert sent["path"] == "/internal/v1/users/profiles"
    assert sent["operation"] == "identity.profiles.read"
    assert_request("lookupRosterProfiles", sent["payload"])


def test_lookup_profiles_skips_the_call_for_no_ids_and_fails_closed() -> None:
    assert asyncio.run(IdentityClient(FakeInternalClient([])).lookup_profiles(set())) == {}
    for failure in (
        httpx.Response(503, json={}),
        httpx.Response(200, json={"items": [{"id": "not-a-uuid"}]}),
        httpx.ConnectError("down"),
    ):
        with pytest.raises(IdentityUnavailable):
            asyncio.run(IdentityClient(FakeInternalClient([failure])).lookup_profiles({uuid4()}))
    with pytest.raises(IdentityUnavailable):
        asyncio.run(IdentityClient(None).lookup_profiles({uuid4()}))


def test_record_audit_sends_a_contract_event_and_requires_201() -> None:
    owner = uuid4()
    fake = FakeInternalClient([httpx.Response(201)])
    asyncio.run(
        IdentityClient(fake).record_audit(
            "finance.report.downloaded",
            actor_id=owner,
            request_id="req-1",
            metadata={
                "format": "csv",
                "from_date": "2026-10-01",
                "to_date": "2026-10-31",
                "row_count": 12,
            },
        )
    )
    [sent] = fake.sent
    assert sent["path"] == "/internal/v1/security-audit-events"
    assert sent["operation"] == "identity.audit.write"
    assert sent["request_id"] == "req-1"
    assert sent["payload"]["actorId"] == str(owner)
    assert_request("recordServiceAuditEvent", sent["payload"])


@pytest.mark.parametrize(
    "outcome",
    [httpx.Response(200), httpx.Response(403), httpx.Response(503), httpx.ConnectError("down")],
)
def test_record_audit_raises_audit_unavailable_on_anything_but_201(outcome) -> None:
    with pytest.raises(AuditUnavailable):
        asyncio.run(
            IdentityClient(FakeInternalClient([outcome])).record_audit(
                "support.refund_retried", actor_id=uuid4(), request_id="req-2", metadata={}
            )
        )
    with pytest.raises(AuditUnavailable):
        asyncio.run(
            IdentityClient(None).record_audit(
                "support.refund_retried", actor_id=uuid4(), request_id="req-3", metadata={}
            )
        )
