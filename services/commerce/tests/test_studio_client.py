"""StudioClient.get_studio reads the public getStudio contract, cached 60 s (FR-068)."""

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

from commerce import studio_client
from commerce.studio_client import StudioClient, StudioProfile, StudioUnavailable

OPENAPI_PATH = Path(__file__).parents[3] / "contracts" / "openapi.yaml"
URI = "urn:iris:openapi"
STUDIO_ID = "6f1b1f0e-3c1c-4c55-9a43-2f1c0b0f7a11"


@cache
def _document() -> dict[str, Any]:
    return yaml.safe_load(OPENAPI_PATH.read_text(encoding="utf-8"))


def assert_response(operation_id: str, status: int, body: Any) -> None:
    for path, item in _document()["paths"].items():
        for method, operation in item.items():
            if isinstance(operation, dict) and operation.get("operationId") == operation_id:
                pointer = path.replace("~", "~0").replace("/", "~1")
                ref = (
                    f"/paths/{pointer}/{method}/responses/{status}/content/application~1json/schema"
                )
                registry = Registry().with_resource(
                    URI, Resource.from_contents(_document(), default_specification=DRAFT202012)
                )
                validator = jsonschema.Draft202012Validator(
                    {"$ref": f"{URI}#{ref}"},
                    registry=registry,
                    format_checker=jsonschema.FormatChecker(),
                )
                errors = [error.message for error in validator.iter_errors(body)]
                assert not errors, errors
                return
    raise KeyError(operation_id)


class FakeHttp:
    def __init__(self, timezone: str) -> None:
        self.timezone = timezone
        self.requests: list[httpx.Request] = []
        self.fail = False

    async def get(self, url, *, headers):
        request = httpx.Request("GET", url, headers=headers)
        self.requests.append(request)
        if self.fail:
            raise httpx.ConnectError("studio down")
        body = {"id": STUDIO_ID, "name": "Iris", "timezone": self.timezone, "currency": "EUR"}
        assert_response("getStudio", 200, body)  # only contract-valid answers are accepted
        return httpx.Response(200, json=body, request=request)


class FakeInternal:
    """Stands in for AuthenticatedServiceClient: a base URL and the shared HTTP client."""

    base_url = "https://studio.internal"

    def __init__(self, timezone: str = "Europe/Paris") -> None:
        self.http_client = FakeHttp(timezone)

    @property
    def calls(self) -> int:
        return len(self.http_client.requests)

    @property
    def timezone(self) -> str:
        return self.http_client.timezone

    @timezone.setter
    def timezone(self, value: str) -> None:
        self.http_client.timezone = value

    @property
    def fail(self) -> bool:
        return self.http_client.fail

    @fail.setter
    def fail(self, value: bool) -> None:
        self.http_client.fail = value


@pytest.fixture(autouse=True)
def clock(monkeypatch: pytest.MonkeyPatch) -> dict[str, float]:
    now = {"t": 1000.0}
    studio_client.clear_profile_cache()
    monkeypatch.setattr(studio_client.time, "monotonic", lambda: now["t"])
    yield now
    studio_client.clear_profile_cache()


def test_profile_is_cached_for_sixty_seconds(clock) -> None:
    async def scenario() -> None:
        internal = FakeInternal()
        client = StudioClient(internal)
        assert await client.get_studio() == StudioProfile(timezone="Europe/Paris", currency="EUR")
        await client.get_studio()
        assert internal.calls == 1
        clock["t"] += 59
        await StudioClient(internal).get_studio()  # a new wrapper shares the cache
        assert internal.calls == 1
        internal.timezone = "Asia/Tokyo"
        clock["t"] += 2
        assert (await client.get_studio()).timezone == "Asia/Tokyo"
        assert internal.calls == 2

    asyncio.run(scenario())


def test_stale_profile_is_served_when_studio_is_down(clock) -> None:
    async def scenario() -> None:
        internal = FakeInternal()
        client = StudioClient(internal)
        await client.get_studio()
        internal.fail = True
        clock["t"] += 120
        assert (await client.get_studio()).timezone == "Europe/Paris"

    asyncio.run(scenario())


def test_unavailable_without_cache_raises(clock) -> None:
    async def scenario() -> None:
        internal = FakeInternal()
        internal.fail = True
        with pytest.raises(StudioUnavailable):
            await StudioClient(internal).get_studio()
        with pytest.raises(StudioUnavailable):
            await StudioClient(None).get_studio()

    asyncio.run(scenario())


def test_request_is_the_unauthenticated_public_get() -> None:
    async def scenario() -> None:
        internal = FakeInternal()
        await StudioClient(internal).get_studio()
        (request,) = internal.http_client.requests
        assert request.method == "GET"
        assert str(request.url) == "https://studio.internal/api/v1/studio"
        assert "authorization" not in request.headers
        assert "x-request-id" in request.headers

    asyncio.run(scenario())


def test_quote_parses_the_contract_response_including_the_class_title() -> None:
    from uuid import uuid4

    booking_id, student_id = uuid4(), uuid4()

    class QuoteInternal:
        async def post_json(self, path, payload, *, operation, expected_statuses):
            assert path == f"/internal/v1/studio/bookings/{booking_id}/settlement-quote"
            body = {
                "bookingId": str(booking_id),
                "studentId": str(student_id),
                "classId": str(uuid4()),
                "status": "pending_payment",
                "priceMinor": 1500,
                "currency": "EUR",
                "expiresAt": "2026-10-20T10:00:00Z",
                "classStartsAt": "2026-10-21T17:30:00Z",
                "classTitle": {"fr": "Flux du matin", "en": None},
                "settlementType": None,
            }
            assert_response("getBookingSettlementQuote", 200, body)
            return httpx.Response(200, json=body)

    async def scenario() -> None:
        quote = await StudioClient(QuoteInternal()).quote(booking_id)
        assert quote is not None
        assert (quote.class_title, quote.class_title_en) == ("Flux du matin", None)
        assert quote.class_starts_at == "2026-10-21T17:30:00Z"

    asyncio.run(scenario())
