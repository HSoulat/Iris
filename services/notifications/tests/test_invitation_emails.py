"""Internal invitation email: Identity-only, sent immediately, outcome reported (FR-009)."""

import asyncio
from datetime import UTC, datetime, timedelta

import httpx
import jwt
from iris_security.workload import WorkloadOIDCSettings, WorkloadOIDCTokenVerifier

from notifications.main import app

URL = "/internal/v1/invitation-emails"
BODY = {
    "email": "prof@example.test",
    "acceptUrl": "https://iris.example.test/invitations/accept#token=secret-token-value",
    "expiresAt": "2026-10-24T09:00:00Z",
    "language": "en",
}
AUTH = {"Authorization": "Bearer signed-workload-token"}


class Verifier(WorkloadOIDCTokenVerifier):
    def __init__(self, service: str, scope: str) -> None:
        super().__init__(
            WorkloadOIDCSettings(
                issuer="https://issuer.example.test",
                jwks_url="https://issuer.example.test/jwks",
                audience="iris-internal",
            )
        )
        now = datetime.now(UTC)
        self.claims = {
            "sub": f"service:{service}",
            "client_id": service,
            "token_use": "service",
            "iat": now.timestamp(),
            "exp": (now + timedelta(minutes=4)).timestamp(),
            "scope": scope,
        }

    def verify_access_token(self, token: str) -> dict[str, object]:
        if token != "signed-workload-token":
            raise jwt.InvalidTokenError("Invalid test token")
        return self.claims


class RecordingSender:
    def __init__(self, fail: bool = False) -> None:
        self.sent = []
        self.fail = fail

    async def send(self, message) -> None:
        if self.fail:
            raise RuntimeError("provider down")
        self.sent.append(message)


async def _post(verifier, sender, body=BODY) -> httpx.Response:
    previous = (app.state.workload_token_verifier, getattr(app.state, "email_sender", None))
    app.state.workload_token_verifier = verifier
    app.state.email_sender = sender
    try:
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://test"
        ) as client:
            return await client.post(URL, json=body, headers=AUTH)
    finally:
        app.state.workload_token_verifier, app.state.email_sender = previous


def test_only_identity_with_the_invitation_scope_may_send() -> None:
    async def run() -> None:
        sender = RecordingSender()
        scope = "notifications.invitation_email.send"
        assert (await _post(Verifier("studio", scope), sender)).status_code == 401
        wrong_scope = Verifier("identity", "notifications.events.accept")
        assert (await _post(wrong_scope, sender)).status_code == 401
        assert (await _post(None, sender)).status_code == 503
        assert sender.sent == []

    asyncio.run(run())


def test_invitation_is_emailed_with_the_link_in_the_requested_language() -> None:
    async def run() -> None:
        sender = RecordingSender()
        verifier = Verifier("identity", "notifications.invitation_email.send")
        response = await _post(verifier, sender)
        assert response.status_code == 200
        assert response.json() == {"status": "sent"}
        [message] = sender.sent
        assert message.to == "prof@example.test"
        assert message.subject == "Your invitation to teach with Iris"
        assert BODY["acceptUrl"] in message.text
        assert "2026-10-24" in message.text

        plain_http = {**BODY, "acceptUrl": "http://evil.example/invitations/accept#token=x"}
        assert (await _post(verifier, sender, plain_http)).status_code == 422

    asyncio.run(run())


def test_missing_or_failing_provider_is_reported_not_raised() -> None:
    async def run() -> None:
        verifier = Verifier("identity", "notifications.invitation_email.send")
        assert (await _post(verifier, None)).json() == {"status": "not_configured"}
        assert (await _post(verifier, RecordingSender(fail=True))).json() == {"status": "failed"}

    asyncio.run(run())
