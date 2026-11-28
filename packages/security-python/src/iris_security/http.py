"""FastAPI dependencies that authenticate users and internal workloads.

Services place a ``UserTokenVerifier``, an ``IdentityAuthority``, and a
``WorkloadOIDCTokenVerifier`` on ``app.state``; a missing component fails closed with 503.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from typing import Annotated

import jwt
from fastapi import Depends, Header, HTTPException, Request, status
from jwt.exceptions import PyJWKClientError
from starlette.concurrency import run_in_threadpool

from iris_security.authorization import Principal
from iris_security.principal import (
    CSRF_HEADER_NAME,
    SESSION_COOKIE_NAME,
    AuthorityUnavailable,
    bearer_credentials,
    cookie_credentials,
    enforce_agreement_gate,
)
from iris_security.workload import WorkloadIdentity, verify_workload_identity


async def optional_principal(
    request: Request,
    authorization: Annotated[str | None, Header()] = None,
) -> Principal | None:
    """Return the current active principal, None if anonymous, or fail closed."""
    cookie = request.cookies.get(SESSION_COOKIE_NAME)
    if authorization is None and not cookie:
        return None
    if authorization is not None:
        scheme, separator, token = authorization.partition(" ")
        if scheme.lower() != "bearer" or not separator or not token.strip():
            raise _unauthorized()
        verifier = getattr(request.app.state, "user_token_verifier", None)
        if verifier is None:
            raise _unavailable("User authentication is not configured")
        try:
            claims = await run_in_threadpool(verifier.verify_access_token, token.strip())
        except jwt.InvalidTokenError:
            raise _unauthorized() from None
        except PyJWKClientError:
            raise _unavailable("User signing keys are unavailable") from None
        credentials = bearer_credentials(claims)
    else:
        credentials = cookie_credentials(
            cookie or "", request.headers.get(CSRF_HEADER_NAME), request.method
        )

    authority = getattr(request.app.state, "identity_authority", None)
    if authority is None:
        raise _unavailable("Authorization authority is not configured")
    try:
        principal = await authority.resolve(credentials, getattr(request.state, "request_id", None))
    except AuthorityUnavailable:
        raise _unavailable("Authorization status is temporarily unavailable") from None
    if principal is None:
        raise _unauthorized()
    return principal


async def require_principal(
    request: Request,
    principal: Annotated[Principal | None, Depends(optional_principal)],
) -> Principal:
    """Require an authenticated, currently active application user.

    A student who owes the latest end-user agreement gets 428 here, in every service
    (FR-063); the gate sits after ``optional_principal`` so test callers exercise it too.
    """
    if principal is None:
        raise _unauthorized()
    enforce_agreement_gate(principal, request)
    return principal


def require_service(*services: str, operation: str) -> Callable[..., Awaitable[WorkloadIdentity]]:
    """Build a dependency accepting only named workloads holding the operation scope."""

    async def dependency(
        request: Request,
        authorization: Annotated[str | None, Header()] = None,
    ) -> WorkloadIdentity:
        if authorization is None:
            raise _unauthorized()
        scheme, separator, token = authorization.partition(" ")
        if scheme.lower() != "bearer" or not separator or not token.strip():
            raise _unauthorized()
        verifier = getattr(request.app.state, "workload_token_verifier", None)
        if verifier is None:
            raise _unavailable("Workload authentication is not configured")
        try:
            return await run_in_threadpool(
                verify_workload_identity,
                token.strip(),
                verifier,
                expected_service=services,
                operation=operation,
            )
        except jwt.InvalidTokenError:
            raise _unauthorized() from None
        except PermissionError:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Workload is not authorized for this operation",
            ) from None
        except PyJWKClientError:
            raise _unavailable("Workload identity keys are unavailable") from None

    return dependency


def _unauthorized() -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Authentication is required",
        headers={"WWW-Authenticate": "Bearer"},
    )


def _unavailable(detail: str) -> HTTPException:
    return HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=detail)
