"""Sign-in provisions names once and never overwrites them (feature 011, research R2)."""

import asyncio
from collections.abc import Iterator
from pathlib import Path
from uuid import UUID

import pytest
from fixtures.identity_api import identity_api, migrated_url

from identity.main import app
from identity.models.accounts import User


@pytest.fixture(params=["sqlite", "postgresql"])
def database_url(request, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url(request.param, tmp_path, monkeypatch)


class ClaimsVerifier:
    """Returns whatever claims the test sets for the next sign-in."""

    def __init__(self) -> None:
        self.claims: dict[str, object] = {}

    def verify_access_token(self, token: str) -> dict[str, object]:
        return dict(self.claims)


def test_existing_account_keeps_edited_names_and_syncs_email(database_url: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url, real_auth=True) as harness:
            verifier = ClaimsVerifier()
            app.state.oidc_verifier = verifier
            bearer = {"Authorization": "Bearer token"}
            verifier.claims = {"sub": "kc-1", "email": "ana@iris.test", "name": "Ana Old"}
            first = await harness.client.get("/api/v1/me", headers=bearer)
            assert first.status_code == 200, first.text
            user_id = UUID(first.json()["id"])

            async with harness.sessions() as session:
                user = await session.get(User, user_id)
                user.given_name, user.family_name, user.display_name = (
                    "Anaïs",
                    "Martin",
                    "Anaïs Martin",
                )
                await session.commit()

            verifier.claims = {
                "sub": "kc-1",
                "email": "ana.new@iris.test",
                "name": "Other Person",
                "given_name": "Other",
                "family_name": "Person",
            }
            again = await harness.client.get("/api/v1/me", headers=bearer)
            assert again.status_code == 200, again.text
            async with harness.sessions() as session:
                user = await session.get(User, user_id)
                assert (user.given_name, user.family_name) == ("Anaïs", "Martin")
                assert user.display_name == "Anaïs Martin"
                assert user.email == "ana.new@iris.test"

    asyncio.run(scenario())


def test_new_account_takes_claim_names_or_splits_name(database_url: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url, real_auth=True) as harness:
            verifier = ClaimsVerifier()
            app.state.oidc_verifier = verifier
            bearer = {"Authorization": "Bearer token"}
            cases = [
                (
                    {
                        "sub": "kc-a",
                        "email": "a@iris.test",
                        "name": "Zed Zed",
                        "given_name": "Marie Anne",
                        "family_name": "Dupont",
                    },
                    ("Marie Anne", "Dupont"),
                ),
                (
                    {"sub": "kc-b", "email": "b@iris.test", "name": "Jean Paul Durand"},
                    ("Jean Paul", "Durand"),
                ),
                ({"sub": "kc-c", "email": "c@iris.test", "name": "Cher"}, ("Cher", "")),
            ]
            for claims, expected in cases:
                verifier.claims = claims
                response = await harness.client.get("/api/v1/me", headers=bearer)
                assert response.status_code == 200, response.text
                async with harness.sessions() as session:
                    user = await session.get(User, UUID(response.json()["id"]))
                    assert (user.given_name, user.family_name) == expected, claims

    asyncio.run(scenario())
