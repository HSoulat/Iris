"""Feature 011 (T014): studio's contacts lookup against Identity's ``identity.contacts.read``.

Checks the request studio sends and the double's response against the schemas of
``POST /internal/v1/users/contacts`` (``lookupUserContacts``) in the OpenAPI contract.
"""

import asyncio
import json
from functools import cache
from pathlib import Path
from typing import Any
from uuid import uuid4

import httpx
import jsonschema
import yaml
from fixtures.roster_contact import ContactDirectory, contact_item
from referencing import Registry, Resource
from referencing.jsonschema import DRAFT202012

from studio.identity_directory import IdentityDirectory

OPENAPI_PATH = Path(__file__).parents[4] / "contracts" / "openapi.yaml"
OPENAPI_URI = "urn:iris:openapi"
PATH = "/internal/v1/users/contacts"


@cache
def _openapi() -> dict[str, Any]:
    return yaml.safe_load(OPENAPI_PATH.read_text(encoding="utf-8"))


def _errors(schema: dict[str, Any], instance: object) -> list[str]:
    registry = Registry().with_resource(
        OPENAPI_URI, Resource.from_contents(_openapi(), default_specification=DRAFT202012)
    )
    # Resolve "#/components/..." refs against the contract document.
    schema = json.loads(json.dumps(schema).replace('"#/', f'"{OPENAPI_URI}#/'))
    validator = jsonschema.Draft202012Validator(
        schema, registry=registry, format_checker=jsonschema.FormatChecker()
    )
    return [f"{list(e.absolute_path)}: {e.message}" for e in validator.iter_errors(instance)]


def _operation() -> dict[str, Any]:
    return _openapi()["paths"][PATH]["post"]


def _request_schema() -> dict[str, Any]:
    return _operation()["requestBody"]["content"]["application/json"]["schema"]


def _response_schema() -> dict[str, Any]:
    return _operation()["responses"]["200"]["content"]["application/json"]["schema"]


def test_operation_is_documented_for_the_service_caller() -> None:
    assert _operation()["operationId"] == "lookupUserContacts"
    assert _operation()["security"] == [{"serviceAuth": []}]


def test_request_schema_bounds_ids_to_one_through_fifty() -> None:
    ids = [str(uuid4()) for _ in range(50)]
    assert _errors(_request_schema(), {"ids": ids}) == []
    assert _errors(_request_schema(), {"ids": ids[:1]}) == []
    assert _errors(_request_schema(), {"ids": []})
    assert _errors(_request_schema(), {"ids": [*ids, str(uuid4())]})
    assert _errors(_request_schema(), {"ids": ["not-a-uuid"]})
    assert _errors(_request_schema(), {"ids": ids[:1], "extra": 1})


def test_studio_sends_a_request_matching_the_contract_and_reads_the_response() -> None:
    sent: list[httpx.Request] = []
    student = uuid4()

    def handler(request: httpx.Request) -> httpx.Response:
        sent.append(request)
        return httpx.Response(200, json={"items": [contact_item(student)]})

    async def scenario() -> dict:
        directory = IdentityDirectory(
            base_url="http://identity.test", transport=httpx.MockTransport(handler)
        )
        return await directory.lookup_contacts({student})

    result = asyncio.run(scenario())
    assert len(sent) == 1
    assert sent[0].method == "POST"
    assert sent[0].url.path == PATH
    assert _errors(_request_schema(), json.loads(sent[0].content)) == []
    assert json.loads(sent[0].content) == {"ids": [str(student)]}
    assert result[student]["phone"] == "+33612345678"


def test_double_response_matches_the_response_schema_and_omits_unknown_ids() -> None:
    known, unknown = uuid4(), uuid4()
    directory = ContactDirectory(known={known})
    items = asyncio.run(directory.lookup_contacts({known, unknown}))
    assert set(items) == {known}
    assert _errors(_response_schema(), {"items": list(items.values())}) == []
    nulls = {"id": str(known), "phone": None, "address": None, "birthDate": None}
    assert _errors(_response_schema(), {"items": [nulls]}) == []
    assert _errors(_response_schema(), {"items": [{"id": str(known)}]})
