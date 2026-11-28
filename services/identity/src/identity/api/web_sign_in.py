"""Browser sign-in through the identity provider (feature 014, research R1-R4).

``GET /auth/sign-in`` starts the authorization-code flow with PKCE and ``GET /auth/callback``
completes it. Identity acts as the confidential ``iris-web`` client: tokens never reach the
browser and are not stored. Failures redirect to ``/sign-in?error=<code>``; the codes are
stable (``auth.sign_in_cancelled``, ``auth.sign_in_expired``, ``auth.sign_in_unavailable``,
``auth.account_disabled``, ``auth.sign_in_failed``). ``mode=register`` adds
``prompt=create``; a verified subject without an account is provisioned as a student in
every mode. Neither route logs or audits tokens,
codes, email, or ``error_description``.
"""

from __future__ import annotations

import logging
import time
from datetime import UTC, datetime
from typing import Annotated, Literal
from urllib.parse import urlencode

import jwt
from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import RedirectResponse
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from identity.api.problems import CodedProblem
from identity.api.student_accounts import studio_id
from identity.auth.oidc import OIDCWebClient, ProviderRejected, ProviderUnavailable
from identity.auth.rate_limit import SlidingWindowLimiter
from identity.auth.request_source import source_of
from identity.auth.web_sessions import (
    SESSION_COOKIE_NAME,
    credential_digest,
    is_session_active,
    revoke_session,
    touch_session,
)
from identity.auth.web_sign_in import (
    AUTH_COOKIE_NAME,
    clear_auth_cookie,
    consume_request,
    create_request,
    has_second_factor,
    is_account_active,
    open_web_session,
    request_is_valid,
    safe_return_to,
    set_auth_cookie,
    user_by_subject,
)
from identity.db import get_session
from identity.domain.security_audit import record_audit
from identity.domain.student_accounts import AccountDisabled, EmailInUse, upsert_student
from identity.models.accounts import ApplicationSession, AuthorizationRequest, User
from identity.observability import web_sign_in_outcomes

router = APIRouter(tags=["Identity and security"])
logger = logging.getLogger(__name__)
# Per client address and process, like the other public identity routes.
start_limiter = SlidingWindowLimiter(limit=120, window=60.0)
callback_limiter = SlidingWindowLimiter(limit=120, window=60.0)

Session = Annotated[AsyncSession, Depends(get_session)]
_HEADERS = {"Cache-Control": "no-store", "Referrer-Policy": "no-referrer"}
CANCELLED = "auth.sign_in_cancelled"
EXPIRED = "auth.sign_in_expired"
UNAVAILABLE = "auth.sign_in_unavailable"
DISABLED = "auth.account_disabled"
FAILED = "auth.sign_in_failed"


class _SignInFailure(Exception):
    def __init__(self, code: str, user_id=None) -> None:
        super().__init__(code)
        self.code = code
        self.user_id = user_id


def _limit(limiter: SlidingWindowLimiter, request: Request) -> None:
    wait = limiter.check(source_of(request))
    if wait is not None:
        raise CodedProblem(
            429,
            "rate_limit.exceeded",
            "Too many attempts, try again later",
            headers={"Retry-After": str(wait)},
        )


def _web_client(request: Request) -> OIDCWebClient | None:
    return getattr(request.app.state, "oidc_web_client", None)


def _redirect(url: str) -> RedirectResponse:
    return RedirectResponse(url, status_code=302, headers=dict(_HEADERS))


def _failure_redirect(code: str, return_to: str | None) -> RedirectResponse:
    query = {"error": code}
    if return_to and return_to != "/":
        query["returnTo"] = return_to
    response = _redirect("/sign-in?" + urlencode(query))
    clear_auth_cookie(response)
    return response


async def _web_session_of(request: Request, session: AsyncSession) -> ApplicationSession | None:
    cookie = request.cookies.get(SESSION_COOKIE_NAME)
    if not cookie:
        return None
    return await session.scalar(
        select(ApplicationSession).where(
            ApplicationSession.credential_digest == credential_digest(cookie),
            ApplicationSession.session_type == "web",
        )
    )


@router.get(
    "/auth/sign-in",
    operation_id="startWebSignIn",
    status_code=302,
    response_class=RedirectResponse,
)
async def start_web_sign_in(
    request: Request,
    session: Session,
    mode: Annotated[Literal["sign-in", "register", "reauthenticate"], Query()] = "sign-in",
    return_to: Annotated[str | None, Query(alias="returnTo")] = None,
) -> RedirectResponse:
    """Redirect to the identity provider's authorization endpoint."""
    _limit(start_limiter, request)
    started = time.perf_counter()
    target = safe_return_to(return_to)
    client = _web_client(request)
    if client is None:
        logger.error("auth.web_sign_in.start_failed", extra={"code": UNAVAILABLE})
        return _failure_redirect(UNAVAILABLE, target)
    effective = mode
    app_session: ApplicationSession | None = None
    if effective == "reauthenticate":
        app_session = await _web_session_of(request, session)
        if app_session is None or not is_session_active(app_session, privileged=False):
            app_session, effective = None, "sign-in"
    try:
        metadata = await client.discovery()
    except ProviderUnavailable:
        logger.warning(
            "auth.web_sign_in.start_failed",
            extra={"code": UNAVAILABLE, "latency_ms": _ms(started)},
        )
        web_sign_in_outcomes.labels(mode=effective, outcome=UNAVAILABLE).inc()
        return _failure_redirect(UNAVAILABLE, target)
    pending = await create_request(
        session,
        mode=effective,
        return_to=target,
        session_id=app_session.id if app_session else None,
    )
    await session.commit()
    params = {
        "response_type": "code",
        "client_id": client.client_id,
        "redirect_uri": client.redirect_uri,
        "scope": "openid email profile",
        "state": pending.state,
        "nonce": pending.nonce,
        "code_challenge": pending.challenge,
        "code_challenge_method": "S256",
    }
    if effective == "reauthenticate":
        params.update({"prompt": "login", "max_age": "0"})
    elif effective == "register":
        params["prompt"] = "create"
    response = _redirect(metadata.authorization_endpoint + "?" + urlencode(params))
    set_auth_cookie(response, pending.binding)
    logger.info("auth.web_sign_in.started", extra={"mode": effective, "latency_ms": _ms(started)})
    return response


@router.get(
    "/auth/callback",
    operation_id="completeWebSignIn",
    status_code=302,
    response_class=RedirectResponse,
)
async def complete_web_sign_in(
    request: Request,
    session: Session,
    code: str | None = None,
    state: str | None = None,
    error: str | None = None,
) -> RedirectResponse:
    """Finish the flow: create the web session, or refresh it on ``reauthenticate``."""
    _limit(callback_limiter, request)
    started = time.perf_counter()
    row = await consume_request(session, state) if state else None
    await session.commit()  # the request is spent from here on, whatever happens next
    mode = row.mode if row else "sign-in"
    return_to = row.return_to if row else None
    user_id = None
    try:
        user = await _complete(request, session, row, code, error)
        response = _redirect(row.return_to)
        if row.mode == "reauthenticate":
            app_session = await session.get(ApplicationSession, row.session_id)
            await _reauthenticate(session, request, row, app_session, user)
            user_id = user.id
        else:
            user_id = user.id
            await _open_session(session, request, response, user)
        clear_auth_cookie(response)
        await session.commit()
    except _SignInFailure as failure:
        await session.rollback()
        user_id = failure.user_id
        await _record_failure(session, request, mode, failure.code, user_id)
        logger.warning(
            "auth.web_sign_in.failed mode=%s",
            mode,
            extra={"code": failure.code, "latency_ms": _ms(started)},
        )
        return _failure_redirect(failure.code, return_to)
    web_sign_in_outcomes.labels(mode=mode, outcome="succeeded").inc()
    logger.info("auth.web_sign_in.succeeded", extra={"mode": mode, "latency_ms": _ms(started)})
    return response


async def _complete(
    request: Request,
    session: AsyncSession,
    row: AuthorizationRequest | None,
    code: str | None,
    error: str | None,
) -> User:
    """Validate the request and the provider answer; returns the verified, active account."""
    if row is None or not request_is_valid(row, request.cookies.get(AUTH_COOKIE_NAME)):
        raise _SignInFailure(EXPIRED)
    if error:
        raise _SignInFailure(CANCELLED if error == "access_denied" else FAILED)
    client = _web_client(request)
    if not code or client is None:
        raise _SignInFailure(FAILED if code is None else UNAVAILABLE)
    try:
        id_token = await client.exchange_code(code, row.code_verifier)
        claims = await client.verify_id_token(id_token, row.nonce)
    except ProviderUnavailable:
        raise _SignInFailure(UNAVAILABLE) from None
    except (ProviderRejected, jwt.PyJWTError):
        raise _SignInFailure(FAILED) from None
    request.state.web_claims = claims
    user = await user_by_subject(session, str(claims["sub"]))
    if user is None:
        # First sign-in of a verified subject (both modes): same provisioning as the native app.
        try:
            user = await upsert_student(
                session,
                identity_subject=str(claims["sub"]),
                email=str(claims.get("email") or ""),
                display_name=str(claims.get("name") or claims.get("preferred_username") or ""),
                studio_id=studio_id(),
                given_name=str(claims.get("given_name") or ""),
                family_name=str(claims.get("family_name") or ""),
            )
        except (EmailInUse, AccountDisabled, ValueError):
            # Duplicate emails are Keycloak's to report; Iris says nothing about the address.
            raise _SignInFailure(FAILED) from None
    if not is_account_active(user):
        raise _SignInFailure(DISABLED, user.id)
    return user


async def _open_session(
    session: AsyncSession, request: Request, response: RedirectResponse, user: User
) -> None:
    claims = request.state.web_claims
    sid = claims.get("sid") if isinstance(claims.get("sid"), str) else None
    mfa = has_second_factor(claims.get("amr"))
    previous = await _web_session_of(request, session)
    if previous is not None:
        revoke_session(previous)
    app_session = open_web_session(
        session, response, user, provider_session_id=sid, second_factor=mfa
    )
    await record_audit(
        session,
        "auth.web_sign_in.succeeded",
        actor_id=user.id,
        subject_id=user.id,
        request_id=getattr(request.state, "request_id", None),
        metadata={"mfa": mfa, "sessionId": str(app_session.id)},
    )


async def _reauthenticate(
    session: AsyncSession,
    request: Request,
    row: AuthorizationRequest,
    app_session: ApplicationSession | None,
    user: User,
) -> None:
    claims = request.state.web_claims
    if (
        app_session is None
        or app_session.user_id != user.id
        or not is_session_active(app_session, privileged=False)
    ):
        raise _SignInFailure(FAILED, user.id)
    mfa = has_second_factor(claims.get("amr"))
    now = datetime.now(UTC)
    if mfa:
        app_session.mfa_authenticated_at = now
    if isinstance(claims.get("sid"), str):
        app_session.provider_session_id = claims["sid"]
    touch_session(app_session, now)
    await record_audit(
        session,
        "auth.web_reauthentication.succeeded",
        actor_id=user.id,
        subject_id=user.id,
        request_id=getattr(request.state, "request_id", None),
        metadata={"mfa": mfa, "sessionId": str(app_session.id)},
    )


async def _record_failure(
    session: AsyncSession, request: Request, mode: str, code: str, user_id
) -> None:
    web_sign_in_outcomes.labels(mode=mode, outcome=code).inc()
    event = (
        "auth.web_reauthentication.failed"
        if mode == "reauthenticate"
        else "auth.web_sign_in.failed"
    )
    await record_audit(
        session,
        event,
        subject_id=user_id,
        request_id=getattr(request.state, "request_id", None),
        metadata={"error": code},
    )
    await session.commit()


def _ms(started: float) -> float:
    return round((time.perf_counter() - started) * 1000, 1)
