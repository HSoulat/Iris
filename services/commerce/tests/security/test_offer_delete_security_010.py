"""Offer and voucher deletes are owner-only and need recent MFA (feature 010, T185)."""

import asyncio
from collections.abc import Iterator
from pathlib import Path
from uuid import uuid4

import pytest
from fixtures.commerce_api import commerce_api, headers, migrated_url

from commerce.models import PassOffer


@pytest.fixture
def database_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url("sqlite", tmp_path, monkeypatch)


def test_deletes_are_denied_to_everyone_but_a_recent_mfa_owner(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness:
            async with harness.sessions() as session:
                offer = PassOffer(
                    name="Card",
                    description="",
                    session_count=5,
                    validity_days=30,
                    price_minor=5000,
                    currency="EUR",
                    status="draft",
                    version=1,
                    created_by=uuid4(),
                )
                session.add(offer)
                await session.commit()
                offer_id = offer.id
            urls = [f"/api/v1/pass-offers/{offer_id}", f"/api/v1/vouchers/{uuid4()}"]
            callers = [
                {},
                headers(uuid4(), roles="student"),
                headers(uuid4(), roles="professor"),
                {**headers(uuid4(), roles="owner"), "X-Test-No-MFA": "1"},
            ]
            for index, who in enumerate(callers):
                expected = 401 if index == 0 else 403
                for url in urls:
                    response = await harness.client.delete(url, headers=who)
                    assert response.status_code == expected, (url, who)
            # The offer survived; only the owner with recent MFA gets through.
            ok = await harness.client.delete(urls[0], headers=headers(uuid4(), roles="owner"))
            assert ok.status_code == 204

    asyncio.run(scenario())
