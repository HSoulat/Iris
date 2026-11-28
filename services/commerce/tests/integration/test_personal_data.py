"""Internal personal-data slice and erase step for the student export and deletion (T128)."""

import asyncio
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import UUID, uuid4

import httpx
import pytest
from fixtures.commerce_api import commerce_api, migrated_url, seed_pass
from sqlalchemy import select

from commerce.domain.finance import _people
from commerce.domain.pass_ledger import balance
from commerce.identity_client import IdentityClient
from commerce.main import app
from commerce.models import (
    Payment,
    PaymentPartySnapshot,
    Refund,
    StudentPass,
    VoucherOffer,
    VoucherRedemption,
)

READ = {"Authorization": "Bearer service:identity:commerce.personal_data.read"}
ERASE = {"Authorization": "Bearer service:identity:commerce.personal_data.erase"}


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


class _Profiles:
    """Identity profile lookup; unknown users are omitted like a deleted account."""

    def __init__(self, known: dict[UUID, tuple[str, str]]) -> None:
        self.known = known
        self.calls = 0

    async def post_json(self, path, payload, *, operation, expected_statuses, request_id=None):
        self.calls += 1
        return httpx.Response(
            200,
            json={
                "items": [
                    {
                        "id": uid,
                        "displayName": self.known[UUID(uid)][0],
                        "email": self.known[UUID(uid)][1],
                    }
                    for uid in payload["userIds"]
                    if UUID(uid) in self.known
                ]
            },
        )


def _path(user: UUID, suffix: str = "") -> str:
    return f"/internal/v1/personal-data/{user}{suffix}"


async def _seed_history(sessions, student: UUID) -> UUID:
    """A payment with a refund, a redeemed voucher, and a pass; returns the pass ID."""
    pass_id = await seed_pass(sessions, student, 3)
    async with sessions() as session, session.begin():
        payment = Payment(
            student_user_id=student,
            purchase_type="class_booking",
            purchase_reference=uuid4(),
            provider="sandbox",
            amount_minor=1500,
            currency="EUR",
            status="partially_refunded",
            idempotency_key="k-1",
        )
        voucher = VoucherOffer(
            code_digest=uuid4().hex,
            discount_type="fixed",
            discount_value=100,
            currency="EUR",
            redemption_limit=5,
            per_student_limit=1,
            valid_from=datetime.now(UTC) - timedelta(days=1),
            valid_until=datetime.now(UTC) + timedelta(days=1),
            created_by=uuid4(),
        )
        session.add_all([payment, voucher])
        await session.flush()
        session.add_all(
            [
                Refund(
                    payment_id=payment.id,
                    amount_minor=500,
                    reason="owner_partial",
                    note="goodwill",
                    status="succeeded",
                    idempotency_key=f"r-{uuid4()}",
                ),
                VoucherRedemption(
                    voucher_offer_id=voucher.id,
                    student_user_id=student,
                    payment_id=payment.id,
                    discount_minor=100,
                    currency="EUR",
                    status="redeemed",
                    redeemed_at=datetime.now(UTC),
                ),
            ]
        )
    return pass_id


def test_slice_returns_passes_payments_refunds_and_vouchers_to_identity_only(
    database_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(app.state, "workload_token_verifier", _Verifier(), raising=False)

    async def scenario() -> None:
        async with commerce_api(database_url) as harness:
            client = harness.client
            student, other = uuid4(), uuid4()
            await _seed_history(harness.sessions, student)
            await _seed_history(harness.sessions, other)

            response = await client.get(_path(student), headers=READ)
            assert response.status_code == 200, response.text
            body = response.json()
            assert body["service"] == "commerce"
            data = body["data"]
            assert len(data["passes"]) == 1
            assert [e["entryType"] for e in data["passes"][0]["history"]] == ["grant"]
            assert data["passes"][0]["remainingSessions"] == 3
            assert [p["amountMinor"] for p in data["payments"]] == [1500]
            assert [r["amountMinor"] for r in data["refunds"]] == [500]
            assert [v["discountMinor"] for v in data["vouchersUsed"]] == [100]
            assert str(other) not in response.text
            assert "provider_payment_id" not in response.text

            for denied in (
                {"Authorization": "Bearer service:studio:commerce.personal_data.read"},
                {"Authorization": "Bearer service:notifications:commerce.personal_data.read"},
                {"Authorization": "Bearer service:identity:commerce.personal_data.erase"},
            ):
                assert (await client.get(_path(student), headers=denied)).status_code == 403
            assert (await client.get(_path(student))).status_code == 401

    asyncio.run(scenario())


def test_erase_snapshots_the_payer_first_forfeits_sessions_and_is_idempotent(
    database_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(app.state, "workload_token_verifier", _Verifier(), raising=False)
    student = uuid4()
    profiles = _Profiles({student: ("Dana Student", "dana@example.test")})
    monkeypatch.setattr(app.state, "identity_client", profiles, raising=False)

    async def scenario() -> None:
        async with commerce_api(database_url) as harness:
            client = harness.client
            pass_id = await _seed_history(harness.sessions, student)

            assert (await client.post(_path(student, "/erase"), headers=READ)).status_code == 403
            assert (await client.post(_path(student, "/erase"))).status_code == 401
            before = datetime.now(UTC)
            first = await client.post(_path(student, "/erase"), headers=ERASE)
            second = await client.post(_path(student, "/erase"), headers=ERASE)
            assert first.status_code == second.status_code == 204

            async with harness.sessions() as session:
                snapshot = await session.get(PaymentPartySnapshot, student)
                assert (snapshot.name, snapshot.email) == ("Dana Student", "dana@example.test")
                retain = snapshot.retain_until.replace(tzinfo=UTC)
                assert abs(retain - before.replace(year=before.year + 10)) < timedelta(days=2)
                assert await balance(session, pass_id) == 0
                assert (await session.get(StudentPass, pass_id)).status == "revoked"
                # Payments and refunds stay (accounting); only the pass balance is forfeited.
                assert len((await session.scalars(select(Payment))).all()) == 1
                # Reports read the snapshot once identity no longer knows the student.
                people = await _people(session, {student}, IdentityClient(_Profiles({})))
                assert people[student] == ("Dana Student", "dana@example.test")

            # The second run did not ask identity again nor write another forfeit.
            assert profiles.calls == 1

    asyncio.run(scenario())


def test_erase_with_nothing_to_retain_writes_no_snapshot(
    database_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(app.state, "workload_token_verifier", _Verifier(), raising=False)
    monkeypatch.setattr(app.state, "identity_client", _Profiles({}), raising=False)

    async def scenario() -> None:
        async with commerce_api(database_url) as harness:
            response = await harness.client.post(_path(uuid4(), "/erase"), headers=ERASE)
            assert response.status_code == 204
            async with harness.sessions() as session:
                assert (await session.scalars(select(PaymentPartySnapshot))).all() == []

    asyncio.run(scenario())


def test_erase_fails_closed_when_the_payer_cannot_be_snapshotted(
    database_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """With payments but no snapshot and no profile, nothing is forfeited (retry later)."""
    monkeypatch.setattr(app.state, "workload_token_verifier", _Verifier(), raising=False)
    monkeypatch.setattr(app.state, "identity_client", _Profiles({}), raising=False)
    student = uuid4()

    async def scenario() -> None:
        async with commerce_api(database_url) as harness:
            pass_id = await _seed_history(harness.sessions, student)
            response = await harness.client.post(_path(student, "/erase"), headers=ERASE)
            assert response.status_code == 503
            async with harness.sessions() as session:
                assert await balance(session, pass_id) == 3

    asyncio.run(scenario())


def test_erase_waits_with_409_while_a_payment_is_being_confirmed(
    database_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(app.state, "workload_token_verifier", _Verifier(), raising=False)
    student = uuid4()
    monkeypatch.setattr(
        app.state, "identity_client", _Profiles({student: ("D", "d@example.test")}), raising=False
    )

    async def scenario() -> None:
        async with commerce_api(database_url) as harness:
            pass_id = await _seed_history(harness.sessions, student)
            async with harness.sessions() as session, session.begin():
                session.add(
                    Payment(
                        student_user_id=student,
                        purchase_type="session_pass",
                        purchase_reference=uuid4(),
                        provider="sandbox",
                        amount_minor=3000,
                        currency="EUR",
                        status="pending",
                        idempotency_key="k-pending",
                    )
                )
            response = await harness.client.post(_path(student, "/erase"), headers=ERASE)
            assert response.status_code == 409
            async with harness.sessions() as session:
                assert await session.get(PaymentPartySnapshot, student) is None
                assert await balance(session, pass_id) == 3

    asyncio.run(scenario())
