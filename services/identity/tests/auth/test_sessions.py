from datetime import UTC, datetime, timedelta
from types import SimpleNamespace

from fastapi import Response

from identity.auth.csrf import validate_csrf_token
from identity.auth.web_sessions import (
    PRIVILEGED_IDLE_TIMEOUT,
    SESSION_COOKIE_NAME,
    clear_session_cookie,
    is_session_active,
    issue_session_credentials,
    revoke_session,
    set_session_cookie,
    touch_session,
)


def test_session_secrets_are_high_entropy_and_persist_only_digests() -> None:
    credentials = issue_session_credentials()

    assert credentials.cookie_value != credentials.csrf_token
    assert credentials.cookie_digest != credentials.cookie_value
    assert credentials.csrf_digest != credentials.csrf_token
    assert validate_csrf_token(credentials.csrf_digest, credentials.csrf_token)
    assert not validate_csrf_token(credentials.csrf_digest, "incorrect")
    assert not validate_csrf_token(credentials.csrf_digest, None)


def test_cookie_is_host_only_secure_and_http_only() -> None:
    response = Response()
    set_session_cookie(response, "secret-cookie", max_age=300)
    cookie_header = response.headers["set-cookie"].lower()

    assert SESSION_COOKIE_NAME.lower() in cookie_header
    assert "secure" in cookie_header
    assert "httponly" in cookie_header
    assert "samesite=lax" in cookie_header
    assert "path=/" in cookie_header
    assert "domain=" not in cookie_header

    clear_session_cookie(response)
    assert response.headers.getlist("set-cookie")[-1].startswith(f"{SESSION_COOKIE_NAME}=")


def test_privileged_idle_expiry_and_revocation_are_server_enforced() -> None:
    now = datetime(2026, 1, 1, tzinfo=UTC)
    session = SimpleNamespace(
        revoked_at=None,
        expires_at=now + timedelta(hours=1),
        last_activity_at=now - PRIVILEGED_IDLE_TIMEOUT,
    )

    assert not is_session_active(session, now, privileged=True)
    assert is_session_active(session, now, privileged=False)
    touch_session(session, now)
    assert is_session_active(session, now, privileged=True)
    revoke_session(session, now)
    assert not is_session_active(session, now, privileged=False)
