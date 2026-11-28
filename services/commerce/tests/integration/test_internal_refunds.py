"""Notifications reads one refund's authoritative state (FR-066)."""

import asyncio
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import uuid4

import pytest
from fixtures.commerce_api import commerce_api, migrated_url

from commerce.main import app
from commerce.models import Payment, Refund

OPERATION = "commerce.refund.read"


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


def test_notifications_reads_a_refund_and_others_are_denied(
    database_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(app.state, "workload_token_verifier", _Verifier(), raising=False)

    async def scenario() -> None:
        async with commerce_api(database_url) as harness:
            student = uuid4()
            completed = datetime(2026, 10, 18, 9, 30, tzinfo=UTC)
            async with harness.sessions() as session, session.begin():
                payment = Payment(
                    student_user_id=student,
                    purchase_type="class_booking",
                    purchase_reference=uuid4(),
                    provider="sandbox",
                    amount_minor=2500,
                    currency="EUR",
                    idempotency_key="p-1",
                )
                session.add(payment)
                await session.flush()
                refund = Refund(
                    payment_id=payment.id,
                    amount_minor=1200,
                    reason="owner_partial",
                    note="Goodwill",
                    status="succeeded",
                    idempotency_key="r-1",
                    completed_at=completed,
                )
                session.add(refund)
                await session.flush()
                refund_id, payment_id = refund.id, payment.id
            path = f"/internal/v1/commerce/refunds/{refund_id}"
            client = harness.client
            ok = await client.get(path, headers=_bearer("notifications", OPERATION))
            assert ok.status_code == 200, ok.text
            body = ok.json()
            assert set(body) == {
                "refundId",
                "paymentId",
                "studentId",
                "status",
                "amountMinor",
                "currency",
                "completedAt",
            }
            assert body["refundId"] == str(refund_id)
            assert body["paymentId"] == str(payment_id)
            assert body["studentId"] == str(student)
            assert (body["status"], body["amountMinor"], body["currency"]) == (
                "succeeded",
                1200,
                "EUR",
            )
            assert body["completedAt"].startswith("2026-10-18T09:30:00")
            unknown = f"/internal/v1/commerce/refunds/{uuid4()}"
            missing = await client.get(unknown, headers=_bearer("notifications", OPERATION))
            assert missing.status_code == 404
            for headers in (
                _bearer("studio", OPERATION),
                _bearer("identity", OPERATION),
                _bearer("notifications", "commerce.payment_facts.read"),
            ):
                assert (await client.get(path, headers=headers)).status_code == 403
            assert (await client.get(path)).status_code == 401

    asyncio.run(scenario())
