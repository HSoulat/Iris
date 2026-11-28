"""Pass offers, pass purchase/refund, class-cancellation restore, and vouchers (US4)."""

import asyncio
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import UUID, uuid4

import httpx
import pytest
from fixtures.commerce_api import (
    async_fake_identity,
    commerce_api,
    headers,
    key,
    migrated_url,
    seed_pass,
)
from fixtures.support_actions import SpyProvider, owner
from sqlalchemy import func, select

from commerce.domain.pass_ledger import balance
from commerce.domain.vouchers import code_digest, discount_for
from commerce.main import app
from commerce.models import Payment, Refund, StudentPass, VoucherOffer, VoucherRedemption
from commerce.voucher_crypto import encrypt_code


@pytest.fixture(params=["sqlite", "postgresql"])
def database_url(request, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url(request.param, tmp_path, monkeypatch)


@pytest.fixture
def postgres_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url("postgresql", tmp_path, monkeypatch)


OFFER = {
    "name": "10 classes",
    "sessionCount": 10,
    "validityDays": 90,
    "priceMinor": 12000,
    "currency": "EUR",
    "status": "published",
}


def _allow_internal_studio_calls() -> None:
    """Bypass workload-token verification for the Studio-only settlement route."""
    from commerce.api.internal_compensation import router

    for route in router.routes:
        for dependency in route.dependant.dependencies:
            if "require_service" in getattr(dependency.call, "__qualname__", ""):
                app.dependency_overrides[dependency.call] = lambda: None


def test_only_the_owner_manages_offers_and_professors_read_status(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness:
            owner, professor, student = uuid4(), uuid4(), uuid4()
            for user, roles in ((professor, "professor"), (student, "student")):
                denied = await harness.client.post(
                    "/api/v1/pass-offers", json=OFFER, headers=headers(user, roles=roles)
                )
                assert denied.status_code == 403
            created = await harness.client.post(
                "/api/v1/pass-offers", json=OFFER, headers=headers(owner, roles="owner")
            )
            assert created.status_code == 201
            offer_id = created.json()["id"]
            terms = await harness.client.patch(
                f"/api/v1/pass-offers/{offer_id}",
                json={"priceMinor": 1},
                headers=headers(owner, roles="owner"),
            )
            assert terms.status_code == 409  # published terms are immutable

            status = await harness.client.get(
                "/api/v1/admin/pass-offer-status", headers=headers(professor, roles="professor")
            )
            assert status.status_code == 200
            assert set(status.json()["items"][0]) == {"offerId", "status", "redemptionCount"}
            assert (
                await harness.client.get(
                    "/api/v1/admin/pass-offer-status", headers=headers(student)
                )
            ).status_code == 403
            public = await harness.client.get("/api/v1/pass-offers")
            assert [item["id"] for item in public.json()["items"]] == [offer_id]

    asyncio.run(scenario())


def test_pass_purchase_grants_once_and_unused_refund_revokes(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness:
            owner, alice = uuid4(), uuid4()
            offer = (
                await harness.client.post(
                    "/api/v1/pass-offers", json=OFFER, headers=headers(owner, roles="owner")
                )
            ).json()
            checkout = await harness.client.post(
                "/api/v1/checkouts",
                json={
                    "purchaseType": "session_pass",
                    "purchaseReference": offer["id"],
                    "returnUrl": "https://app.example.test/passes",
                },
                headers=headers(alice, key()),
            )
            assert checkout.status_code == 202
            async with harness.sessions() as session:
                payment = await session.get(Payment, UUID(checkout.json()["id"]))
            for event_id in ("buy-1", "buy-1", "buy-2"):  # replay + duplicate success
                await harness.webhook("payment.succeeded", payment.provider_payment_id, event_id)

            passes = (await harness.client.get("/api/v1/passes", headers=headers(alice))).json()
            assert len(passes["items"]) == 1
            assert passes["items"][0]["remainingSessions"] == 10
            pass_id = passes["items"][0]["id"]

            refund_key = key()
            for _ in range(2):
                response = await harness.client.post(
                    f"/api/v1/passes/{pass_id}/refund", headers=headers(alice, refund_key)
                )
                assert response.status_code == 202
            async with harness.sessions() as session:
                refunds = (await session.scalars(select(Refund))).all()
                student_pass = await session.get(StudentPass, UUID(pass_id))
            assert [(r.reason, r.amount_minor) for r in refunds] == [("unused_pass", 12000)]
            assert student_pass.status == "refunded"

    asyncio.run(scenario())


def test_unused_pass_refund_pays_only_the_remainder(database_url: str) -> None:
    async def scenario() -> None:
        provider = SpyProvider()
        async with commerce_api(database_url, provider) as harness, async_fake_identity():
            admin, alice = uuid4(), uuid4()
            offer = (
                await harness.client.post(
                    "/api/v1/pass-offers", json=OFFER, headers=headers(admin, roles="owner")
                )
            ).json()
            checkout = await harness.client.post(
                "/api/v1/checkouts",
                json={
                    "purchaseType": "session_pass",
                    "purchaseReference": offer["id"],
                    "returnUrl": "https://app.example.test/passes",
                },
                headers=headers(alice, key()),
            )
            payment_id = UUID(checkout.json()["id"])
            async with harness.sessions() as session:
                payment = await session.get(Payment, payment_id)
            await harness.webhook("payment.succeeded", payment.provider_payment_id)
            pass_id = (await harness.client.get("/api/v1/passes", headers=headers(alice))).json()[
                "items"
            ][0]["id"]

            partial = await harness.client.post(
                f"/api/v1/admin/payments/{payment_id}/refunds",
                json={"amountMinor": 2000, "reason": "goodwill"},
                headers=owner(idempotency_key=key()),
            )
            assert partial.status_code == 202, partial.text
            response = await harness.client.post(
                f"/api/v1/passes/{pass_id}/refund", headers=headers(alice, key())
            )
            assert response.status_code == 202
            async with harness.sessions() as session:
                refunds = (await session.scalars(select(Refund).order_by(Refund.created_at))).all()
            assert [(r.reason, r.amount_minor) for r in refunds] == [
                ("owner_partial", 2000),
                ("unused_pass", 10000),
            ]
            assert [c["amount"] for c in provider.refund_calls] == [2000, 10000]

    asyncio.run(scenario())


def test_unused_pass_refund_with_nothing_left_skips_the_provider(database_url: str) -> None:
    async def scenario() -> None:
        provider = SpyProvider()
        async with commerce_api(database_url, provider) as harness, async_fake_identity():
            admin, alice = uuid4(), uuid4()
            offer = (
                await harness.client.post(
                    "/api/v1/pass-offers", json=OFFER, headers=headers(admin, roles="owner")
                )
            ).json()
            checkout = await harness.client.post(
                "/api/v1/checkouts",
                json={
                    "purchaseType": "session_pass",
                    "purchaseReference": offer["id"],
                    "returnUrl": "https://app.example.test/passes",
                },
                headers=headers(alice, key()),
            )
            payment_id = UUID(checkout.json()["id"])
            async with harness.sessions() as session:
                payment = await session.get(Payment, payment_id)
            await harness.webhook("payment.succeeded", payment.provider_payment_id)
            pass_id = (await harness.client.get("/api/v1/passes", headers=headers(alice))).json()[
                "items"
            ][0]["id"]
            for amount in (7000, 5000):
                assert (
                    await harness.client.post(
                        f"/api/v1/admin/payments/{payment_id}/refunds",
                        json={"amountMinor": amount, "reason": "goodwill"},
                        headers=owner(idempotency_key=key()),
                    )
                ).status_code == 202
            calls = len(provider.refund_calls)
            response = await harness.client.post(
                f"/api/v1/passes/{pass_id}/refund", headers=headers(alice, key())
            )
            assert response.status_code == 202
            assert len(provider.refund_calls) == calls
            async with harness.sessions() as session:
                refunds = (await session.scalars(select(Refund))).all()
                student_pass = await session.get(StudentPass, UUID(pass_id))
            assert len(refunds) == 2
            assert student_pass.status == "refunded"

    asyncio.run(scenario())


def test_used_pass_cannot_be_refunded(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness:
            alice = uuid4()
            pass_id = await seed_pass(harness.sessions, alice)
            booking = harness.studio.add_booking(alice)
            await harness.client.post(
                f"/api/v1/bookings/{booking}/apply-pass",
                json={"passId": str(pass_id)},
                headers=headers(alice, key()),
            )
            response = await harness.client.post(
                f"/api/v1/passes/{pass_id}/refund", headers=headers(alice, key())
            )
            assert response.status_code == 409

    asyncio.run(scenario())


def test_class_cancellation_restores_pass_sessions_regardless_of_cutoff(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness:
            _allow_internal_studio_calls()
            alice = uuid4()
            pass_id = await seed_pass(harness.sessions, alice, sessions_count=1)
            booking = harness.studio.add_booking(alice)
            await harness.client.post(
                f"/api/v1/bookings/{booking}/apply-pass",
                json={"passId": str(pass_id)},
                headers=headers(alice, key()),
            )
            body = {
                "bookingId": str(booking),
                "classCancellationId": str(uuid4()),
                "reason": "class_cancellation",
                "compensation": "restore_pass_session",
                "idempotencyKey": f"class-cancel:{uuid4()}:{booking}",
            }
            for _ in range(2):  # Studio's worker retries with the same key
                response = await harness.client.post(
                    "/internal/v1/commerce/booking-settlements", json=body
                )
                assert response.status_code == 202
            async with harness.sessions() as session:
                assert await balance(session, pass_id) == 1

    asyncio.run(scenario())


def test_voucher_quote_rules_and_redemption(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness:
            owner, alice = uuid4(), uuid4()
            now = datetime.now(UTC)
            base = {
                "discountType": "percentage",
                "discountValue": 1250,
                "validFrom": (now - timedelta(days=1)).isoformat(),
                "redemptionLimit": 5,
            }
            for code, extra in (
                ("SPRING", {}),
                (
                    "OLDIE",
                    {
                        "validUntil": (now - timedelta(hours=1)).isoformat(),
                        "validFrom": (now - timedelta(days=9)).isoformat(),
                    },
                ),
                ("PASSONLY", {"eligibility": "session_pass"}),
            ):
                created = await harness.client.post(
                    "/api/v1/vouchers",
                    json={**base, "code": code, **extra},
                    headers=headers(owner, roles="owner"),
                )
                assert created.status_code == 201, created.text
                assert created.json()["code"] == code
            # A fixed USD voucher cannot be created for a EUR studio (voucher_currency_mismatch),
            # but the purchase-time currency check still guards one that exists.
            async with harness.sessions() as session:
                usd_id = uuid4()
                session.add(
                    VoucherOffer(
                        id=usd_id,
                        code_digest=code_digest("TENUSD"),
                        code_ciphertext=encrypt_code("TENUSD", usd_id),
                        discount_type="fixed",
                        discount_value=1000,
                        currency="USD",
                        eligibility="all",
                        valid_from=now - timedelta(days=1),
                        redemption_limit=5,
                        per_student_limit=1,
                        status="active",
                        version=1,
                        created_by=owner,
                    )
                )
                await session.commit()
            booking = harness.studio.add_booking(alice, price_minor=1999)

            async def quote(code: str) -> dict:
                response = await harness.client.post(
                    "/api/v1/vouchers/validate",
                    json={
                        "code": code,
                        "purchaseType": "class_booking",
                        "purchaseReference": str(booking),
                    },
                    headers=headers(alice),
                )
                return response.json()

            spring = await quote("spring")
            assert spring["accepted"] is True
            assert spring["discountAmountMinor"] == 249  # 12.5% of 1999, floored
            assert spring["totalAmountMinor"] == 1750
            for code in ("OLDIE", "PASSONLY", "TENUSD", "NOPE"):
                rejected = await quote(code)
                assert rejected["accepted"] is False
                assert code.lower() not in (rejected["rejectionReason"] or "").lower()

            checkout = await harness.client.post(
                "/api/v1/checkouts",
                json={
                    "purchaseType": "class_booking",
                    "purchaseReference": str(booking),
                    "voucherCode": "SPRING",
                    "returnUrl": "https://app.example.test/b",
                },
                headers=headers(alice, key()),
            )
            assert checkout.json()["amountMinor"] == 1750

    asyncio.run(scenario())


def test_per_student_limit_caps_one_students_uses(database_url: str) -> None:
    """FR-012: the owner sets uses per student (default 1) within the total limit."""

    async def scenario() -> None:
        async with commerce_api(database_url) as harness:
            owner, alice, bob = uuid4(), uuid4(), uuid4()
            base = {
                "discountType": "percentage",
                "discountValue": 1000,
                "validFrom": (datetime.now(UTC) - timedelta(days=1)).isoformat(),
                "redemptionLimit": 5,
            }
            too_many = await harness.client.post(
                "/api/v1/vouchers",
                json={**base, "code": "BIGGER", "perStudentLimit": 6},
                headers=headers(owner, roles="owner"),
            )
            assert too_many.status_code == 422
            created = await harness.client.post(
                "/api/v1/vouchers",
                json={**base, "code": "WELCOME"},
                headers=headers(owner, roles="owner"),
            )
            assert created.status_code == 201
            voucher = created.json()
            assert voucher["code"] == "WELCOME"
            assert (voucher["perStudentLimit"], voucher["redemptionLimit"]) == (1, 5)
            assert (voucher["eligibility"], voucher["validFrom"] is not None) == ("all", True)

            async def checkout(student, booking):
                return await harness.client.post(
                    "/api/v1/checkouts",
                    json={
                        "purchaseType": "class_booking",
                        "purchaseReference": str(booking),
                        "voucherCode": "WELCOME",
                        "returnUrl": "https://app.example.test/b",
                    },
                    headers=headers(student, key()),
                )

            async def quote(student, booking) -> dict:
                response = await harness.client.post(
                    "/api/v1/vouchers/validate",
                    json={
                        "code": "WELCOME",
                        "purchaseType": "class_booking",
                        "purchaseReference": str(booking),
                    },
                    headers=headers(student),
                )
                return response.json()

            first = harness.studio.add_booking(alice, price_minor=2000)
            assert (await checkout(alice, first)).status_code < 300
            second = harness.studio.add_booking(alice, price_minor=2000)
            again = await quote(alice, second)
            assert again["accepted"] is False
            assert "already used" in again["rejectionReason"]
            assert (await checkout(alice, second)).status_code in (409, 422)
            assert (await quote(bob, harness.studio.add_booking(bob, 2000)))["accepted"] is True

            raised = await harness.client.patch(
                f"/api/v1/vouchers/{voucher['id']}",
                json={"perStudentLimit": 2},
                headers=headers(owner, roles="owner"),
            )
            assert raised.status_code == 200
            assert raised.json()["perStudentLimit"] == 2
            assert (await quote(alice, second))["accepted"] is True
            above_total = await harness.client.patch(
                f"/api/v1/vouchers/{voucher['id']}",
                json={"perStudentLimit": 9},
                headers=headers(owner, roles="owner"),
            )
            assert above_total.status_code == 422

    asyncio.run(scenario())


def test_discounts_never_exceed_the_price() -> None:
    voucher = VoucherOffer(discount_type="fixed", discount_value=5000, currency="EUR")
    assert discount_for(voucher, 1200, "EUR") == 1200
    percentage = VoucherOffer(discount_type="percentage", discount_value=10000)
    assert discount_for(percentage, 999, "EUR") == 999


def test_redemption_limit_holds_under_concurrent_checkouts(postgres_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(postgres_url) as harness:
            owner = uuid4()
            await harness.client.post(
                "/api/v1/vouchers",
                json={
                    "code": "ONCE",
                    "discountType": "percentage",
                    "discountValue": 1000,
                    "validFrom": (datetime.now(UTC) - timedelta(days=1)).isoformat(),
                    "redemptionLimit": 1,
                },
                headers=headers(owner, roles="owner"),
            )
            # The owner's list exposes the full code with what is needed to manage the voucher.
            listed = (
                await harness.client.get("/api/v1/vouchers", headers=headers(owner, roles="owner"))
            ).json()["items"]
            [once] = [item for item in listed if item["discountValue"] == 1000]
            assert once["code"] == "ONCE"
            assert (once["eligibility"], once["redemptionLimit"]) == ("all", 1)
            assert once["validFrom"] is not None
            students = [uuid4() for _ in range(6)]
            bookings = [harness.studio.add_booking(student) for student in students]
            responses = await asyncio.gather(
                *(
                    harness.client.post(
                        "/api/v1/checkouts",
                        json={
                            "purchaseType": "class_booking",
                            "purchaseReference": str(booking),
                            "voucherCode": "ONCE",
                            "returnUrl": "https://app.example.test/b",
                        },
                        headers=headers(student, key()),
                    )
                    for student, booking in zip(students, bookings, strict=True)
                )
            )
            assert sorted(r.status_code for r in responses).count(202) == 1
            async with harness.sessions() as session:
                used = await session.scalar(select(func.count()).select_from(VoucherRedemption))
            assert used == 1

    asyncio.run(scenario())


class _AuditRecorder:
    """Stands in for Identity's internal audit write."""

    def __init__(self) -> None:
        self.events: list[tuple[str, dict]] = []

    async def post_json(self, path, payload, *, operation, expected_statuses, request_id=None):
        import httpx

        assert path == "/internal/v1/security-audit-events"
        self.events.append((payload["eventType"], payload["metadata"]))
        return httpx.Response(201)


def test_voucher_attempts_are_throttled_and_locked(
    database_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """FR-022/SC-029: 10 failures per account or 30 per address in 15 minutes; lock at 20."""
    from commerce.main import app

    recorder = _AuditRecorder()
    monkeypatch.setattr(app.state, "identity_client", recorder, raising=False)

    async def scenario() -> None:
        async with commerce_api(database_url) as harness:
            owner = uuid4()
            now = datetime.now(UTC)
            for code, extra in (
                ("REAL", {}),
                (
                    "EXPIRED",
                    {
                        "validFrom": (now - timedelta(days=9)).isoformat(),
                        "validUntil": (now - timedelta(days=1)).isoformat(),
                    },
                ),
            ):
                created = await harness.client.post(
                    "/api/v1/vouchers",
                    json={
                        "code": code,
                        "discountType": "percentage",
                        "discountValue": 1000,
                        "validFrom": (now - timedelta(days=1)).isoformat(),
                        "redemptionLimit": 50,
                        **extra,
                    },
                    headers=headers(owner, roles="owner"),
                )
                assert created.status_code == 201

            async def quote(student, code: str) -> httpx.Response:
                return await harness.client.post(
                    "/api/v1/vouchers/validate",
                    json={
                        "code": code,
                        "purchaseType": "class_booking",
                        "purchaseReference": str(harness.studio.add_booking(student, 2000)),
                    },
                    headers=headers(student),
                )

            # Per account: the 11th attempt is refused, even with a valid code.
            alice = uuid4()
            for attempt in range(10):
                response = await quote(alice, f"GUESS{attempt}")
                assert response.status_code == 200
                assert response.json()["accepted"] is False
            refused = await quote(alice, "REAL")
            assert refused.status_code == 429
            assert "try again later" in refused.json()["detail"].lower()
            assert ("abuse.attempts_throttled", {"scope": "voucher", "subject": "account"}) in (
                recorder.events
            )

            # Per voucher: 20 rejected attempts against EXPIRED lock it (spread over accounts).
            # This also pushes the shared test address to 30 failures.
            students = [uuid4() for _ in range(4)]
            for index in range(20):
                assert (await quote(students[index % 4], "EXPIRED")).json()["accepted"] is False
            listed = (
                await harness.client.get("/api/v1/vouchers", headers=headers(owner, roles="owner"))
            ).json()["items"]
            old = next(item for item in listed if item["status"] == "locked")
            assert any(event == "abuse.voucher_locked" for event, _ in recorder.events)
            for _event, metadata in recorder.events:
                assert "EXPIRED" not in str(metadata) and "GUESS" not in str(metadata)

            # Per address: 30 failures from one address refuse everyone there.
            assert (await quote(uuid4(), "REAL")).status_code == 429

            unlocked = await harness.client.post(
                f"/api/v1/vouchers/{old['id']}/unlock", headers=headers(owner, roles="owner")
            )
            assert unlocked.status_code == 200
            assert unlocked.json()["status"] == "expired"
            professor = await harness.client.post(
                f"/api/v1/vouchers/{old['id']}/unlock", headers=headers(uuid4(), roles="professor")
            )
            assert professor.status_code == 403

    asyncio.run(scenario())


def test_a_locked_voucher_is_indistinguishable_from_an_unknown_code(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness:
            owner, student = uuid4(), uuid4()
            created = await harness.client.post(
                "/api/v1/vouchers",
                json={
                    "code": "SHUT",
                    "discountType": "percentage",
                    "discountValue": 1000,
                    "validFrom": (datetime.now(UTC) - timedelta(days=1)).isoformat(),
                    "redemptionLimit": 5,
                },
                headers=headers(owner, roles="owner"),
            )
            async with harness.sessions() as session, session.begin():
                voucher = await session.get(VoucherOffer, UUID(created.json()["id"]))
                voucher.locked_at = datetime.now(UTC)

            async def reason(code: str) -> str:
                response = await harness.client.post(
                    "/api/v1/vouchers/validate",
                    json={
                        "code": code,
                        "purchaseType": "class_booking",
                        "purchaseReference": str(harness.studio.add_booking(student, 2000)),
                    },
                    headers=headers(student),
                )
                return response.json()["rejectionReason"]

            assert await reason("SHUT") == await reason("NOSUCHCODE")

    asyncio.run(scenario())
