"""Studio asks whether any payment exists, for the currency lock (FR-068)."""

import asyncio
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import uuid4

import pytest
from fixtures.commerce_api import commerce_api, migrated_url

from commerce.main import app
from commerce.models import Payment

PATH = "/internal/v1/commerce/payment-facts"
OPERATION = "commerce.payment_facts.read"


@pytest.fixture
def database_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url("sqlite", tmp_path, monkeypatch)


class _Verifier:
    def verify_access_token(self, token: str) -> dict:
        _, _, rest = token.partition(":")
        service, _, operation = rest.partition(":")
        now = datetime.now(UTC)
        return {
            "sub": f"service:{service}",
            "client_id": service,
            "token_use": "service",
            "iat": now.timestamp(),
            "exp": (now + timedelta(minutes=4)).timestamp(),
            "scope": operation,
        }


def _bearer(service: str, operation: str) -> dict[str, str]:
    return {"Authorization": f"Bearer service:{service}:{operation}"}


def test_only_studio_with_the_scope_reads_payment_facts(
    database_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(app.state, "workload_token_verifier", _Verifier(), raising=False)

    async def scenario() -> None:
        async with commerce_api(database_url) as harness:
            client = harness.client
            ok = await client.get(PATH, headers=_bearer("studio", OPERATION))
            assert ok.status_code == 200, ok.text
            assert ok.json() == {"hasPayments": False}
            denied = [
                _bearer("studio", "commerce.booking_settlements.create"),
                _bearer("identity", OPERATION),
                _bearer("notifications", OPERATION),
            ]
            for headers in denied:
                assert (await client.get(PATH, headers=headers)).status_code == 403
            assert (await client.get(PATH)).status_code == 401
            # A signed-in owner is not a workload.
            owner = {"X-Test-User": str(uuid4()), "X-Test-Roles": "owner"}
            assert (await client.get(PATH, headers=owner)).status_code == 401

    asyncio.run(scenario())


def test_has_payments_turns_true_once_a_payment_exists(
    database_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(app.state, "workload_token_verifier", _Verifier(), raising=False)

    async def scenario() -> None:
        async with commerce_api(database_url) as harness:
            headers = _bearer("studio", OPERATION)
            assert (await harness.client.get(PATH, headers=headers)).json() == {
                "hasPayments": False
            }
            async with harness.sessions() as session, session.begin():
                session.add(
                    Payment(
                        student_user_id=uuid4(),
                        purchase_type="class_booking",
                        purchase_reference=uuid4(),
                        provider="sandbox",
                        amount_minor=1500,
                        currency="EUR",
                        idempotency_key="k-1",
                    )
                )
            response = await harness.client.get(PATH, headers=headers)
            assert response.json() == {"hasPayments": True}

    asyncio.run(scenario())
