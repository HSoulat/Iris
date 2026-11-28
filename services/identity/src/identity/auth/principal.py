"""Resolve the calling user inside Identity itself (the authority for every other service)."""

from __future__ import annotations

import os
from datetime import UTC, datetime
from typing import Annotated
from uuid import UUID

import jwt
from fastapi import Depends, Header, HTTPException, Request
from iris_security.authorization import Principal, Role
from iris_security.principal import (
    CSRF_HEADER_NAME,
    SAFE_METHODS,
    credential_digest,
    enforce_agreement_gate,
)
from jwt.exceptions import PyJWKClientError
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool

from identity.auth.web_sessions import SESSION_COOKIE_NAME
from identity.db import get_session
from identity.domain.student_accounts import bearer_status, cookie_status


def configured_studio_id() -> UUID:
    value = os.environ.get("IRIS_STUDIO_ID")
    if not value:
        raise HTTPException(status_code=503, detail="Studio scope is not configured")
    return UUID(value)


async def require_principal(
    request: Request,
    session: Annotated[AsyncSession, Depends(get_session)],
    authorization: Annotated[str | None, Header()] = None,
) -> Principal:
    """Authenticate via bearer token or browser session and return current access state."""
    studio_id = configured_studio_id()
    cookie = request.cookies.get(SESSION_COOKIE_NAME)
    authenticated_at: datetime | None = None
    if authorization is not None:
        scheme, _, token = authorization.partition(" ")
        verifier = getattr(request.app.state, "oidc_verifier", None)
        if scheme.lower() != "bearer" or not token.strip():
            raise _unauthorized()
        if verifier is None:
            raise HTTPException(status_code=503, detail="Sign-in is not configured")
        try:
            claims = await run_in_threadpool(verifier.verify_access_token, token.strip())
        except jwt.InvalidTokenError:
            raise _unauthorized() from None
        except PyJWKClientError:
            raise HTTPException(status_code=503, detail="Signing keys are unavailable") from None
        sid = claims.get("sid")
        authenticated_at = _auth_time(claims)
        status = await bearer_status(
            session,
            identity_subject=str(claims["sub"]),
            provider_session_id=sid if isinstance(sid, str) else None,
            studio_id=studio_id,
        )
    elif cookie:
        csrf = request.headers.get(CSRF_HEADER_NAME)
        status = await cookie_status(
            session,
            credential_digest=credential_digest(cookie),
            csrf_token_digest=credential_digest(csrf) if csrf else None,
            require_csrf=request.method.upper() not in SAFE_METHODS,
            studio_id=studio_id,
        )
    else:
        raise _unauthorized()
    await session.commit()
    if not status.active or status.user_id is None:
        raise _unauthorized()
    principal = Principal(
        user_id=status.user_id,
        roles=frozenset(Role(role) for role in status.roles),
        studio_id=studio_id,
        active=True,
        mfa_authenticated_at=status.mfa_authenticated_at,
        authenticated_at=authenticated_at if authorization is not None else status.authenticated_at,
        agreement_acceptance_required=status.agreement_acceptance_required,
    )
    enforce_agreement_gate(principal, request)  # FR-063: 428 before any student operation
    return principal


def _auth_time(claims: dict[str, object]) -> datetime | None:
    """Sign-in time from the token's ``auth_time`` claim (epoch seconds); None if absent/invalid."""
    value = claims.get("auth_time")
    if isinstance(value, bool) or not isinstance(value, int | float):
        return None
    try:
        return datetime.fromtimestamp(value, UTC)
    except (OverflowError, OSError, ValueError):
        return None


def _unauthorized() -> HTTPException:
    return HTTPException(
        status_code=401, detail="Authentication is required", headers={"WWW-Authenticate": "Bearer"}
    )
