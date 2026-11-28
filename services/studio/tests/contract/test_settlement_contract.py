"""Every booking settlement studio dispatches matches `settleBookingCompensation` in the contract.

Commerce refuses fields the contract does not list, so a payload that drifts from the contract
is rejected and retried until it fails: no refund or pass restoration would ever settle.
"""

import asyncio
from datetime import UTC, datetime
from functools import cache
from pathlib import Path
from typing import Any
from uuid import uuid4

import jsonschema
import pytest
import yaml
from fixtures.booking_api import migrated_url
from referencing import Registry, Resource
from referencing.jsonschema import DRAFT202012
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from studio.domain.settlement_dispatch import SETTLEMENT_PATH, dispatch_due
from studio.models import SettlementRequest

OPENAPI_PATH = Path(__file__).parents[4] / "contracts" / "openapi.yaml"
OPENAPI_URI = "urn:iris:openapi"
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


class RecordingCommerce:
    def __init__(self) -> None:
        self.sent: list[dict[str, Any]] = []

    async def post_json(self, path, payload, *, operation, expected_statuses, request_id=None):
        self.sent.append({"path": path, "payload": payload})


@pytest.fixture
def database_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    yield from migrated_url("sqlite", tmp_path, monkeypatch)


def test_dispatched_settlements_match_the_contract(database_url: str) -> None:
    async def scenario() -> None:
        engine = create_async_engine(database_url)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        try:
            async with sessions() as session, session.begin():
                for reason, compensation, cancellation, override in (
                    ("student_cancellation", "refund_payment", None, False),
                    ("student_cancellation", "refund_payment", None, True),
                    ("class_cancellation", "restore_pass_session", uuid4(), False),
                    ("class_cancellation", "none", uuid4(), False),
                ):
                    session.add(
                        SettlementRequest(
                            booking_id=uuid4(),
                            class_cancellation_id=cancellation,
                            reason=reason,
                            compensation=compensation,
                            idempotency_key=uuid4().hex,
                            policy_override=override,
                            next_attempt_at=datetime.now(UTC),
                        )
                    )
            commerce = RecordingCommerce()
            async with sessions() as session:
                assert await dispatch_due(session, commerce) == 4
            assert len(commerce.sent) == 4
            for sent in commerce.sent:
                assert sent["path"] == SETTLEMENT_PATH
                assert_settlement_request(sent["payload"])
            assert [s["payload"]["policyOverride"] for s in commerce.sent].count(True) == 1
        finally:
            await engine.dispose()

    asyncio.run(scenario())
