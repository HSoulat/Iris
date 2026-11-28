"""The end-user agreement gate in studio (FR-063, research §24, constitution III).

Identity's status response carries ``agreementAcceptanceRequired``. The body used here is built
from the response schema in the published contract and validated against it, then served by a
fake identity status client behind the real ``IdentityAuthority`` and cookie handling, so the
whole shared chain (status request, principal mapping, 428 gate) is exercised.
"""

import asyncio
from collections.abc import Iterator
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import httpx
import jsonschema
import pytest
import yaml
from fixtures.booking_api import STUDIO_ID, add_class, booking_api, key, migrated_url
from iris_security.http import optional_principal
from iris_security.principal import SESSION_COOKIE_NAME, STATUS_PATH, IdentityAuthority

from studio.main import app

CONTRACT = Path(__file__).parents[4] / "contracts/openapi.yaml"
COOKIE = {"Cookie": f"{SESSION_COOKIE_NAME}=opaque-browser-session"}


def contract_status_body(user_id: UUID, role: str, **overrides: Any) -> dict[str, Any]:
    """A status response conforming to identity's published schema."""
    paths = yaml.safe_load(CONTRACT.read_text())["paths"]
    schema = paths[STATUS_PATH]["post"]["responses"]["200"]["content"]["application/json"]["schema"]
    body = {
        "active": True,
        "userId": str(user_id),
        "roles": [role],
        "mfaAuthenticatedAt": (
            datetime.now(UTC).isoformat().replace("+00:00", "Z") if role == "owner" else None
        ),
        "agreementAcceptanceRequired": False,
        **overrides,
    }
    body = {name: value for name, value in body.items() if value is not ...}
    jsonschema.validate(body, schema)
    return body


class StatusClient:
    def __init__(self, body: dict[str, Any]) -> None:
        self.body = body

    async def post_json(self, path, payload, *, operation, expected_statuses, request_id=None):
        assert path == STATUS_PATH
        return httpx.Response(200, json=self.body)


@pytest.fixture
def database_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url("sqlite", tmp_path, monkeypatch)


def serve(body: dict[str, Any]) -> None:
    """Resolve principals through the real authority; drop the stub caller override."""
    app.dependency_overrides.pop(optional_principal, None)
    app.state.identity_authority = IdentityAuthority(StatusClient(body), STUDIO_ID)


def test_required_agreement_blocks_student_reads_and_writes(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            student = uuid4()
            class_id = await add_class(sessions)
            serve(contract_status_body(student, "student", agreementAcceptanceRequired=True))

            read = await client.get("/api/v1/bookings", headers=COOKIE)
            write = await client.post(
                f"/api/v1/classes/{class_id}/bookings",
                headers={**COOKIE, "Idempotency-Key": key()},
            )
            for response in (read, write):
                assert response.status_code == 428, response.text
                assert response.json()["type"] == "agreement-acceptance-required"
                assert response.json()["code"] == "agreement.acceptance_required"

    asyncio.run(scenario())


@pytest.mark.parametrize("absent", [False, True], ids=["false", "absent"])
def test_student_behaves_as_before_without_the_requirement(database_url: str, absent: bool) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            student = uuid4()
            class_id = await add_class(sessions)
            serve(
                contract_status_body(
                    student, "student", agreementAcceptanceRequired=... if absent else False
                )
            )
            assert (await client.get("/api/v1/bookings", headers=COOKIE)).status_code == 200
            booked = await client.post(
                f"/api/v1/classes/{class_id}/bookings",
                headers={**COOKIE, "Idempotency-Key": key()},
            )
            assert booked.status_code == 201, booked.text

    asyncio.run(scenario())


def test_owner_is_not_gated(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            class_id = await add_class(sessions)
            # Even a payload that wrongly flags an owner leaves the owner unaffected.
            serve(contract_status_body(uuid4(), "owner", agreementAcceptanceRequired=True))
            roster = await client.get(f"/api/v1/classes/{class_id}/roster", headers=COOKIE)
            assert roster.status_code == 200, roster.text

    asyncio.run(scenario())
