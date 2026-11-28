"""The settlement quote carries the class title and start Commerce snapshots (research §21)."""

import asyncio
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from functools import cache
from pathlib import Path
from uuid import uuid4

import jsonschema
import pytest
import yaml
from fixtures.booking_api import add_class, booking_api, migrated_url
from referencing import Registry, Resource
from referencing.jsonschema import DRAFT202012

from integration.test_class_admin import _WorkloadVerifier
from studio.models import Booking, ClassSession

OPENAPI_PATH = Path(__file__).parents[4] / "contracts" / "openapi.yaml"
URI = "urn:iris:openapi"
POINTER = (
    "/paths/~1internal~1v1~1studio~1bookings~1{bookingId}~1settlement-quote/post/responses/200/"
    "content/application~1json/schema"
)
READ = {"Authorization": "Bearer service:commerce:studio.bookings.read"}


@pytest.fixture
def database_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url("sqlite", tmp_path, monkeypatch)


@cache
def _registry() -> Registry:
    document = yaml.safe_load(OPENAPI_PATH.read_text(encoding="utf-8"))
    return Registry().with_resource(
        URI, Resource.from_contents(document, default_specification=DRAFT202012)
    )


def assert_contract(body: dict) -> None:
    validator = jsonschema.Draft202012Validator(
        {"$ref": f"{URI}#{POINTER}"},
        registry=_registry(),
        format_checker=jsonschema.FormatChecker(),
    )
    errors = [error.message for error in validator.iter_errors(body)]
    assert not errors, errors


def test_quote_includes_localized_class_title_and_start(
    database_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    from studio.main import app

    monkeypatch.setattr(app.state, "workload_token_verifier", _WorkloadVerifier(), raising=False)

    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            class_id = await add_class(sessions, price_minor=1500)
            booking_id = uuid4()
            async with sessions() as session, session.begin():
                item = await session.get(ClassSession, class_id)
                item.title, item.title_en = "Flux du matin", "Morning flow"
                session.add(
                    Booking(
                        id=booking_id,
                        class_session_id=class_id,
                        student_user_id=uuid4(),
                        status="pending_payment",
                        price_minor=1500,
                        currency="EUR",
                        expires_at=datetime.now(UTC) + timedelta(minutes=10),
                        idempotency_key=uuid4().hex,
                        version=1,
                    )
                )
            path = f"/internal/v1/studio/bookings/{booking_id}/settlement-quote"
            response = await client.post(path, headers=READ)
            assert response.status_code == 200
            body = response.json()
            assert body["classTitle"] == {"fr": "Flux du matin", "en": "Morning flow"}
            assert body["classStartsAt"]
            assert_contract(body)

            async with sessions() as session, session.begin():
                (await session.get(ClassSession, class_id)).title_en = None
            untranslated = (await client.post(path, headers=READ)).json()
            assert untranslated["classTitle"] == {"fr": "Flux du matin", "en": None}
            assert_contract(untranslated)

    asyncio.run(scenario())
