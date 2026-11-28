"""Refund retry and partial refund are owner-only with recent MFA; denials change nothing."""

import asyncio
from collections.abc import Iterator
from pathlib import Path
from uuid import uuid4

import pytest
from fixtures.commerce_api import async_fake_identity, commerce_api, headers, key, migrated_url
from fixtures.support_actions import SpyProvider, failed_refund, refunds_of, settled_payment


@pytest.fixture
def database_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url("sqlite", tmp_path, monkeypatch)


def test_retry_and_partial_refund_deny_everyone_but_the_owner(database_url: str) -> None:
    async def scenario() -> None:
        provider = SpyProvider()
        async with commerce_api(database_url, provider) as harness, async_fake_identity() as ident:
            _, _, payment_id = await settled_payment(harness, 2000)
            refund_id = await failed_refund(harness, payment_id, 2000, "cancel:sec-1")
            retry = f"/api/v1/admin/refunds/{refund_id}/retry"
            partial = f"/api/v1/admin/payments/{payment_id}/refunds"
            retry_body = {"reason": "try again"}
            partial_body = {"amountMinor": 100, "reason": "goodwill"}

            assert (await harness.client.post(retry, json=retry_body)).status_code == 401
            assert (await harness.client.post(partial, json=partial_body)).status_code == 401
            stale = {**headers(uuid4(), key(), roles="owner"), "X-Test-No-MFA": "1"}
            cases = [
                headers(uuid4(), key(), roles="student"),
                headers(uuid4(), key(), roles="professor"),
                stale,
            ]
            for who in cases:
                assert (
                    await harness.client.post(retry, json=retry_body, headers=who)
                ).status_code == 403
                assert (
                    await harness.client.post(partial, json=partial_body, headers=who)
                ).status_code == 403

            assert ident.events == []
            assert provider.refund_calls == []
            refunds = await refunds_of(harness, payment_id)
            assert [r.status for r in refunds] == ["failed"]

    asyncio.run(scenario())
