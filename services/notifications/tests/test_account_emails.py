"""Internal account emails (US2 email change): Identity-only, sent now, outcome reported."""

import asyncio
import logging
from datetime import UTC, datetime, timedelta

import httpx
import jwt
import pytest
from iris_security.workload import WorkloadOIDCSettings, WorkloadOIDCTokenVerifier

from notifications.main import app

URL = "/internal/v1/account-emails"
BODY = {
    "kind": "email_change_confirmation",
    "email": "new@example.test",
    "link": "https://iris.example.test/account/email/confirm#token=secret-token-value",
    "language": "en",
}
OP = "notifications.account_email.send"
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


def test_only_identity_with_the_account_email_scope_may_send() -> None:
    async def run() -> None:
        sender = RecordingSender()
        assert (await _post(Verifier("studio", OP), sender)).status_code == 401
        wrong = Verifier("identity", "notifications.invitation_email.send")
        assert (await _post(wrong, sender)).status_code == 401
        assert (await _post(None, sender)).status_code == 503
        assert sender.sent == []

    asyncio.run(run())


def test_confirmation_is_sent_in_both_languages() -> None:
    async def run() -> None:
        verifier = Verifier("identity", OP)
        for language, subject_word in (("en", "email"), ("fr", "e-mail")):
            sender = RecordingSender()
            response = await _post(verifier, sender, {**BODY, "language": language})
            assert response.status_code == 202
            [message] = sender.sent
            assert message.to == "new@example.test"
            assert BODY["link"] in message.text
            assert subject_word in message.subject.lower()
        # The two languages differ.
        en, fr = RecordingSender(), RecordingSender()
        await _post(verifier, en)
        await _post(verifier, fr, {**BODY, "language": "fr"})
        assert en.sent[0].subject != fr.sent[0].subject

    asyncio.run(run())


def test_confirmation_requires_a_https_link() -> None:
    async def run() -> None:
        verifier = Verifier("identity", OP)
        sender = RecordingSender()
        no_link = {k: v for k, v in BODY.items() if k != "link"}
        assert (await _post(verifier, sender, no_link)).status_code == 422
        plain = {**BODY, "link": "http://evil.example/confirm#token=x"}
        assert (await _post(verifier, sender, plain)).status_code == 422
        assert sender.sent == []

    asyncio.run(run())


def test_changed_notice_goes_to_the_old_address_without_a_link() -> None:
    async def run() -> None:
        verifier = Verifier("identity", OP)
        for language in ("en", "fr"):
            sender = RecordingSender()
            body = {
                "kind": "email_changed_notice",
                "email": "old@example.test",
                "language": language,
            }
            response = await _post(verifier, sender, body)
            assert response.status_code == 202
            [message] = sender.sent
            assert message.to == "old@example.test"
            assert "http" not in message.text
        unknown = {"kind": "other", "email": "old@example.test"}
        assert (await _post(verifier, sender, unknown)).status_code == 422

    asyncio.run(run())


def test_failing_provider_gives_502() -> None:
    async def run() -> None:
        verifier = Verifier("identity", OP)
        response = await _post(verifier, RecordingSender(fail=True))
        assert response.status_code == 502
        assert response.json() == {"status": "failed"}

    asyncio.run(run())


def test_missing_provider_is_reported_like_invitations() -> None:
    async def run() -> None:
        response = await _post(Verifier("identity", OP), None)
        assert response.status_code == 200
        assert response.json() == {"status": "not_configured"}

    asyncio.run(run())


def test_logs_hold_the_kind_and_outcome_only(caplog: pytest.LogCaptureFixture) -> None:
    async def run() -> None:
        verifier = Verifier("identity", OP)
        notice = {"kind": "email_changed_notice", "email": "old@example.test"}
        for sender in (RecordingSender(), RecordingSender(fail=True), None):
            await _post(verifier, sender)
            await _post(verifier, sender, notice)

    # Migration tests run Alembic's fileConfig, which disables existing loggers and resets
    # root handlers; re-enable the module logger and attach the capture handler to it.
    logger = logging.getLogger("notifications.api.account_emails")
    logger.disabled = False
    logger.addHandler(caplog.handler)
    try:
        with caplog.at_level(logging.DEBUG, logger=logger.name):
            asyncio.run(run())
    finally:
        logger.removeHandler(caplog.handler)
    text = caplog.text
    assert "email_change_confirmation" in text
    assert "email_changed_notice" in text
    for secret in ("new@example.test", "old@example.test", "secret-token-value", "/account/email"):
        assert secret not in text
