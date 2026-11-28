"""Principal.authenticated_at (feature 011 T005): bearer auth_time, cookie and test sessions."""

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from uuid import UUID

import pytest
from fixtures.identity_api import STUDIO_ID, add_web_session, identity_api, migrated_url
from starlette.requests import Request

from identity.auth.principal import require_principal
from identity.auth.web_sessions import SESSION_COOKIE_NAME


@pytest.fixture
def database_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    monkeypatch.setenv("IRIS_ENV", "test")
    monkeypatch.setenv("IRIS_STUDIO_ID", str(STUDIO_ID))
    yield from migrated_url("sqlite", tmp_path, monkeypatch)


class _Verifier:
    def __init__(self, claims: dict[str, object]) -> None:
        self.claims = claims

    def verify_access_token(self, token: str) -> dict[str, object]:
        return self.claims


def _request(*, verifier=None, cookie: str | None = None) -> Request:
    headers = [(b"cookie", f"{SESSION_COOKIE_NAME}={cookie}".encode())] if cookie else []
    app = SimpleNamespace(state=SimpleNamespace(oidc_verifier=verifier))
    return Request({"type": "http", "method": "GET", "headers": headers, "app": app})


async def _bearer(harness, user_id: UUID, claims: dict[str, object]):
    async with harness.sessions() as session:
        subject = f"sub-{user_id}"
        return await require_principal(
            _request(verifier=_Verifier({"sub": subject, **claims})), session, "Bearer token"
        )


def test_bearer_authenticated_at_comes_from_auth_time(database_url: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url, real_auth=True) as harness:
            user = await harness.add_user("a@example.test", ("owner",))
            principal = await _bearer(harness, user, {"auth_time": 1_700_000_000})
            assert principal.authenticated_at == datetime.fromtimestamp(1_700_000_000, UTC)
            for claims in ({}, {"auth_time": "soon"}, {"auth_time": True}):
                assert (await _bearer(harness, user, claims)).authenticated_at is None

    import asyncio

    asyncio.run(scenario())


def test_cookie_authenticated_at_is_session_sign_in_time(database_url: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url, real_auth=True) as harness:
            user = await harness.add_user("b@example.test", ("owner",))
            signed_in = datetime.now(UTC).replace(microsecond=0) - timedelta(minutes=5)
            web = await add_web_session(harness.sessions, user, now=signed_in)
            async with harness.sessions() as session:
                principal = await require_principal(_request(cookie=web.cookie), session, None)
            assert principal.authenticated_at == signed_in

    import asyncio

    asyncio.run(scenario())
