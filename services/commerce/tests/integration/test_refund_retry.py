"""Owner retry of a failed refund: same idempotency key, audited first, never twice (FR-055)."""

import asyncio
from collections.abc import Iterator
from pathlib import Path
from uuid import uuid4

import pytest
from fixtures.commerce_api import async_fake_identity, commerce_api, migrated_url
from fixtures.support_actions import (
    SpyProvider,
    failed_refund,
    owner,
    refunds_of,
    settled_payment,
)

from commerce.models import Payment, Refund

REASON = {"reason": "Provider confirmed the outage is over"}


@pytest.fixture(params=["sqlite", "postgresql"])
def database_url(request, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url(request.param, tmp_path, monkeypatch)


@pytest.fixture
def postgres_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url("postgresql", tmp_path, monkeypatch)


def _url(refund_id) -> str:
    return f"/api/v1/admin/refunds/{refund_id}/retry"


def test_retry_reuses_the_stored_key_and_audits_first(database_url: str) -> None:
    async def scenario() -> None:
        provider = SpyProvider()
        async with commerce_api(database_url, provider) as harness, async_fake_identity() as ident:
            _, _, payment_id = await settled_payment(harness, 2000)
            refund_id = await failed_refund(harness, payment_id, 2000, "cancel:retry-1")
            who = uuid4()

            response = await harness.client.post(_url(refund_id), json=REASON, headers=owner(who))
            assert response.status_code == 202, response.text

            refunds = await refunds_of(harness, payment_id)
            assert len(refunds) == 1
            assert refunds[0].id == refund_id
            assert refunds[0].status == "succeeded"
            assert refunds[0].idempotency_key == "cancel:retry-1"
            assert provider.refund_calls == [{"amount": 2000, "key": "cancel:retry-1"}]
            assert [event["eventType"] for event in ident.events] == ["support.refund_retried"]
            assert ident.events[0]["actorId"] == str(who)
            assert ident.events[0]["metadata"]["refund_id"] == str(refund_id)
            async with harness.sessions() as session:
                assert (await session.get(Payment, payment_id)).status == "refunded"

    asyncio.run(scenario())


def test_only_failed_refunds_are_retryable(database_url: str) -> None:
    async def scenario() -> None:
        provider = SpyProvider()
        async with commerce_api(database_url, provider) as harness, async_fake_identity() as ident:
            _, _, payment_id = await settled_payment(harness, 2000)
            refund_id = await failed_refund(harness, payment_id, 2000, "cancel:retry-2")
            assert (
                await harness.client.post(_url(refund_id), json=REASON, headers=owner())
            ).status_code == 202
            # The refund succeeded: a second retry is refused and refunds nothing more.
            again = await harness.client.post(_url(refund_id), json=REASON, headers=owner())
            assert again.status_code == 409
            assert len(provider.refund_calls) == 1
            assert len(ident.events) == 1

            async with harness.sessions() as session:
                pending = await session.get(Refund, refund_id)
                pending.status = "pending"
                pending.provider_refund_id = None
                await session.commit()
            assert (
                await harness.client.post(_url(refund_id), json=REASON, headers=owner())
            ).status_code == 409
            assert len(ident.events) == 1

    asyncio.run(scenario())


def test_unknown_refund_and_bad_reason(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness, async_fake_identity() as ident:
            assert (
                await harness.client.post(_url(uuid4()), json=REASON, headers=owner())
            ).status_code == 404
            _, _, payment_id = await settled_payment(harness, 2000)
            refund_id = await failed_refund(harness, payment_id, 2000, "cancel:retry-3")
            for body in ({}, {"reason": ""}, {"reason": "x" * 501}):
                response = await harness.client.post(_url(refund_id), json=body, headers=owner())
                assert response.status_code == 422
            assert ident.events == []
            assert (await refunds_of(harness, payment_id))[0].status == "failed"

    asyncio.run(scenario())


def test_audit_failure_gives_503_and_changes_nothing(database_url: str) -> None:
    async def scenario() -> None:
        provider = SpyProvider()
        async with (
            commerce_api(database_url, provider) as harness,
            async_fake_identity(fail=True),
        ):
            _, _, payment_id = await settled_payment(harness, 2000)
            refund_id = await failed_refund(harness, payment_id, 2000, "cancel:retry-4")
            response = await harness.client.post(_url(refund_id), json=REASON, headers=owner())
            assert response.status_code == 503
            [refund] = await refunds_of(harness, payment_id)
            assert refund.status == "failed"
            assert refund.attempts == 12
            assert provider.refund_calls == []

    asyncio.run(scenario())


def test_retry_is_refused_when_a_later_refund_covers_the_payment(database_url: str) -> None:
    async def scenario() -> None:
        provider = SpyProvider()
        async with commerce_api(database_url, provider) as harness, async_fake_identity():
            _, _, payment_id = await settled_payment(harness, 2000)
            refund_id = await failed_refund(harness, payment_id, 2000, "cancel:retry-5")
            partial = await harness.client.post(
                f"/api/v1/admin/payments/{payment_id}/refunds",
                json={"amountMinor": 500, "reason": "goodwill"},
                headers=owner(idempotency_key="k" * 20),
            )
            assert partial.status_code == 202
            calls = len(provider.refund_calls)
            response = await harness.client.post(_url(refund_id), json=REASON, headers=owner())
            assert response.status_code == 409
            assert len(provider.refund_calls) == calls

    asyncio.run(scenario())


def test_a_provider_failure_keeps_the_refund_retryable(database_url: str) -> None:
    async def scenario() -> None:
        provider = SpyProvider()
        async with commerce_api(database_url, provider) as harness, async_fake_identity():
            _, _, payment_id = await settled_payment(harness, 2000)
            refund_id = await failed_refund(harness, payment_id, 2000, "cancel:retry-6")
            provider.fail = True
            response = await harness.client.post(_url(refund_id), json=REASON, headers=owner())
            assert response.status_code == 202  # scheduled; the worker keeps retrying the key
            [refund] = await refunds_of(harness, payment_id)
            assert refund.status == "pending"
            assert refund.idempotency_key == "cancel:retry-6"

    asyncio.run(scenario())


def test_concurrent_retries_refund_once(postgres_url: str) -> None:
    """Needs real row locks: the second request waits, then finds the refund no longer failed."""

    async def scenario() -> None:
        provider = SpyProvider()
        provider.delay = 0.3
        async with commerce_api(postgres_url, provider) as harness, async_fake_identity():
            _, _, payment_id = await settled_payment(harness, 2000)
            refund_id = await failed_refund(harness, payment_id, 2000, "cancel:retry-7")
            first, second = await asyncio.gather(
                harness.client.post(_url(refund_id), json=REASON, headers=owner()),
                harness.client.post(_url(refund_id), json=REASON, headers=owner()),
            )
            assert sorted([first.status_code, second.status_code]) == [202, 409]
            assert len(provider.refund_calls) == 1
            assert len(await refunds_of(harness, payment_id)) == 1

    asyncio.run(scenario())
