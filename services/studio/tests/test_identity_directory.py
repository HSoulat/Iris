"""Tests for the studio service's REST-only public teacher projection."""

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

from studio.identity_directory import (
    AuditUnavailable,
    IdentityAudit,
    IdentityDirectory,
    IdentityDirectoryUnavailable,
)


def test_identity_directory_requests_only_public_teacher_fields() -> None:
    async def run() -> None:
        studio_id = uuid4()
        teacher_id = uuid4()
        seen: list[httpx.Request] = []

        async def respond(request: httpx.Request) -> httpx.Response:
            seen.append(request)
            return httpx.Response(
                200,
                json={
                    "items": [
                        {"id": str(teacher_id), "displayName": "Maya Chen"},
                    ]
                },
            )

        directory = IdentityDirectory(
            "http://identity:8000/",
            transport=httpx.MockTransport(respond),
        )
        names = await directory.get_teacher_display_names(studio_id, {teacher_id})

        assert names == {teacher_id: "Maya Chen"}
        assert len(seen) == 1
        assert seen[0].url.path == "/api/v1/public/teachers"
        assert seen[0].url.params.get("studioId") == str(studio_id)
        assert seen[0].url.params.get_list("ids") == [str(teacher_id)]

        async def omit_teacher(_: httpx.Request) -> httpx.Response:
            return httpx.Response(200, json={"items": []})

        incomplete_directory = IdentityDirectory(
            "http://identity:8000",
            transport=httpx.MockTransport(omit_teacher),
        )
        try:
            await incomplete_directory.get_teacher_display_names(studio_id, {teacher_id})
        except IdentityDirectoryUnavailable:
            pass
        else:
            raise AssertionError("Missing active-teacher records must fail explicitly")

    asyncio.run(run())


# Audit-write (feature 002): requests validated against the merged OpenAPI contract.
OPENAPI_PATH = Path(__file__).parents[3] / "contracts" / "openapi.yaml"


@cache
def _openapi() -> dict[str, Any]:
    return yaml.safe_load(OPENAPI_PATH.read_text(encoding="utf-8"))


def assert_audit_request(body: dict[str, Any]) -> None:
    uri = "urn:iris:openapi"
    pointer = (
        "/paths/~1internal~1v1~1security-audit-events/post/requestBody/content/"
        "application~1json/schema"
    )
    registry = Registry().with_resource(
        uri, Resource.from_contents(_openapi(), default_specification=DRAFT202012)
    )
    validator = jsonschema.Draft202012Validator(
        {"$ref": f"{uri}#{pointer}"}, registry=registry, format_checker=jsonschema.FormatChecker()
    )
    errors = [error.message for error in validator.iter_errors(body)]
    assert not errors, errors


@dataclass
class FakeInternalClient:
    outcome: httpx.Response | Exception
    sent: list[dict[str, Any]] = field(default_factory=list)

    async def post_json(self, path, payload, *, operation, expected_statuses, request_id=None):
        self.sent.append({"path": path, "payload": payload, "operation": operation})
        if isinstance(self.outcome, Exception):
            raise self.outcome
        if self.outcome.status_code not in expected_statuses:
            raise httpx.HTTPStatusError("unexpected", request=None, response=self.outcome)
        return self.outcome


@pytest.mark.parametrize(
    "event_type",
    [
        "support.booking_cancelled",
        "support.refund_override",
        "support.waitlist_moved",
        "support.waitlist_offered",
        "support.restoration_retried",
    ],
)
def test_studio_audit_events_match_the_contract(event_type: str) -> None:
    fake = FakeInternalClient(httpx.Response(201))
    asyncio.run(
        IdentityAudit(fake).record_audit(
            event_type,
            actor_id=uuid4(),
            request_id="req-1",
            metadata={"target_id": str(uuid4()), "reason": "Phoned the studio"},
        )
    )
    [sent] = fake.sent
    assert sent["path"] == "/internal/v1/security-audit-events"
    assert sent["operation"] == "identity.audit.write"
    assert_audit_request(sent["payload"])


@pytest.mark.parametrize(
    "outcome", [httpx.Response(200), httpx.Response(503), httpx.ConnectError("down")]
)
def test_studio_audit_fails_closed(outcome) -> None:
    with pytest.raises(AuditUnavailable):
        asyncio.run(
            IdentityAudit(FakeInternalClient(outcome)).record_audit(
                "support.waitlist_moved", actor_id=uuid4(), request_id="r", metadata={}
            )
        )
    with pytest.raises(AuditUnavailable):
        asyncio.run(
            IdentityAudit(None).record_audit(
                "support.waitlist_moved", actor_id=uuid4(), request_id="r", metadata={}
            )
        )
