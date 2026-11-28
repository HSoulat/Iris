"""Resolve end-user principals through Identity's authoritative status check.

Resource services verify the bearer-token signature locally, then ask Identity whether the
account, session, and studio roles are currently active. Browser sessions are forwarded only
as one-way digests; raw cookies, CSRF tokens, and access tokens never leave the service.
"""

from __future__ import annotations

import hashlib
import os
from collections.abc import Collection
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any, Protocol, TypeVar
from urllib.parse import urlparse
from uuid import UUID

import jwt
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse
from jwt import PyJWKClient

from iris_security.authorization import Principal, Role
from iris_security.tls import ssl_context

SESSION_COOKIE_NAME = "__Host-iris_session"
CSRF_HEADER_NAME = "X-CSRF-Token"
STATUS_OPERATION = "identity.authorization.status"
STATUS_PATH = "/internal/v1/authorization/status"
SAFE_METHODS = frozenset({"GET", "HEAD", "OPTIONS"})
AGREEMENT_PROBLEM_TYPE = "agreement-acceptance-required"
AGREEMENT_PROBLEM_CODE = "agreement.acceptance_required"
_AGREEMENT_EXEMPT_ATTRIBUTE = "__iris_agreement_exempt__"
_PRIVILEGED_ROLES = frozenset({Role.OWNER, Role.PROFESSOR})
_Endpoint = TypeVar("_Endpoint")


class AuthorityUnavailable(Exception):
    """Identity could not provide an authoritative answer; callers must fail closed."""


@dataclass(frozen=True, slots=True)
class UserOIDCSettings:
    """Trusted issuer and API audience for end-user access tokens."""

    issuer: str
    jwks_url: str
    audience: str
    algorithms: tuple[str, ...] = ("RS256",)

    def __post_init__(self) -> None:
        if not self.issuer or not self.jwks_url or not self.audience:
            raise ValueError("User OIDC issuer, JWKS URL, and audience must be configured")
        if urlparse(self.issuer).scheme != "https" or urlparse(self.jwks_url).scheme != "https":
            raise ValueError("User OIDC issuer and JWKS URLs must use HTTPS")
        if not self.algorithms or any(
            algorithm not in {"RS256", "ES256"} for algorithm in self.algorithms
        ):
            raise ValueError("Only RS256 and ES256 user signing algorithms are supported")

    @classmethod
    def from_environment(cls) -> UserOIDCSettings | None:
        """Load the shared OIDC trust settings, or None when sign-in is not configured."""
        names = ("OIDC_ISSUER", "OIDC_JWKS_URL", "OIDC_API_AUDIENCE")
        values = [os.environ.get(name) for name in names]
        if not any(values):
            return None
        return cls(
            issuer=values[0] or "",
            jwks_url=values[1] or "",
            audience=values[2] or "",
            algorithms=tuple(
                algorithm.strip()
                for algorithm in os.environ.get("OIDC_ALLOWED_ALGORITHMS", "RS256").split(",")
                if algorithm.strip()
            ),
        )


class UserTokenVerifier:
    """Verify end-user access tokens for the Iris API audience."""

    def __init__(self, settings: UserOIDCSettings, jwks_client: PyJWKClient | None = None):
        self.settings = settings
        self.jwks_client = jwks_client or PyJWKClient(
            settings.jwks_url,
            ssl_context=ssl_context(),
            cache_jwk_set=True,
            cache_keys=True,
            max_cached_keys=16,
            timeout=5,
        )

    def verify_access_token(self, token: str) -> dict[str, object]:
        """Return claims after issuer, audience, signature, and time validation."""
        signing_key = self.jwks_client.get_signing_key_from_jwt(token).key
        claims = jwt.decode(
            token,
            signing_key,
            algorithms=list(self.settings.algorithms),
            audience=self.settings.audience,
            issuer=self.settings.issuer,
            options={"require": ["exp", "iat", "sub", "iss", "aud"]},
        )
        if claims.get("token_use") == "service":
            raise jwt.InvalidTokenError("Workload tokens cannot authenticate users")
        if not isinstance(claims.get("sub"), str) or not claims["sub"]:
            raise jwt.InvalidTokenError("Token subject is invalid")
        return claims


@dataclass(frozen=True, slots=True)
class UserCredentials:
    """Verified, non-secret request facts forwarded to Identity."""

    identity_subject: str | None = None
    provider_session_id: str | None = None
    session_credential_digest: str | None = None
    csrf_token_digest: str | None = None
    require_csrf: bool = False


def credential_digest(value: str) -> str:
    """Return the one-way digest Identity persists for session and CSRF credentials."""
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def bearer_credentials(claims: dict[str, object]) -> UserCredentials:
    """Build forwarded credentials from verified access-token claims."""
    session_id = claims.get("sid")
    return UserCredentials(
        identity_subject=str(claims["sub"]),
        provider_session_id=session_id if isinstance(session_id, str) and session_id else None,
    )


def cookie_credentials(cookie_value: str, csrf_token: str | None, method: str) -> UserCredentials:
    """Build forwarded credentials for a browser session without sending raw secrets."""
    return UserCredentials(
        session_credential_digest=credential_digest(cookie_value),
        csrf_token_digest=credential_digest(csrf_token) if csrf_token else None,
        require_csrf=method.upper() not in SAFE_METHODS,
    )


def status_request(credentials: UserCredentials, studio_id: UUID) -> dict[str, object]:
    """Serialize the Identity authorization-status request body."""
    body: dict[str, object] = {"studioId": str(studio_id)}
    if credentials.identity_subject is not None:
        body["identitySubject"] = credentials.identity_subject
        body["sessionId"] = credentials.provider_session_id
    else:
        body["sessionCredentialDigest"] = credentials.session_credential_digest
        body["csrfTokenDigest"] = credentials.csrf_token_digest
        body["requireCsrf"] = credentials.require_csrf
    return body


def principal_from_status(payload: Any, studio_id: UUID) -> Principal | None:
    """Map an Identity status response to a principal; inactive accounts yield None."""
    if not isinstance(payload, dict) or not isinstance(payload.get("active"), bool):
        raise AuthorityUnavailable("Identity returned an invalid status response")
    if not payload["active"]:
        return None
    try:
        user_id = UUID(str(payload["userId"]))
        roles = frozenset(Role(role) for role in payload.get("roles", []))
        raw_mfa = payload.get("mfaAuthenticatedAt")
        mfa_at = (
            datetime.fromisoformat(raw_mfa.replace("Z", "+00:00")).astimezone(UTC)
            if isinstance(raw_mfa, str)
            else None
        )
        # Absent means false (services built before the agreement gate); only a student is
        # ever gated, so owners and professors pass whatever the payload says (FR-063).
        agreement_required = (
            payload.get("agreementAcceptanceRequired") is True
            and Role.STUDENT in roles
            and not roles & _PRIVILEGED_ROLES
        )
    except (KeyError, TypeError, ValueError) as error:
        raise AuthorityUnavailable("Identity returned an invalid status response") from error
    return Principal(
        user_id=user_id,
        roles=roles,
        studio_id=studio_id,
        active=True,
        mfa_authenticated_at=mfa_at,
        agreement_acceptance_required=agreement_required,
    )


class AgreementAcceptanceRequired(HTTPException):
    """428: the student must accept the latest end-user agreement first (FR-063)."""

    def __init__(self) -> None:
        super().__init__(
            status_code=428, detail="The latest end-user agreement must be accepted first"
        )


def agreement_exempt(endpoint: _Endpoint) -> _Endpoint:
    """Mark a route function as reachable while the agreement is unaccepted.

    Apply under the route decorator. Only identity uses this, for exactly: GET /me,
    GET /agreement/current, POST /me/agreement-acceptances, DELETE /auth/web-session, and
    GET /csrf (research §24).
    """
    setattr(endpoint, _AGREEMENT_EXEMPT_ATTRIBUTE, True)
    return endpoint


def enforce_agreement_gate(principal: Principal, request: Request) -> None:
    """Raise 428 for a student who owes the agreement, unless the route is exempt."""
    if not principal.agreement_acceptance_required:
        return
    endpoint = request.scope.get("endpoint")
    if endpoint is not None and getattr(endpoint, _AGREEMENT_EXEMPT_ATTRIBUTE, False):
        return
    raise AgreementAcceptanceRequired()


def install_agreement_gate_handler(app: FastAPI) -> None:
    """Answer the gate with a problem body whose type and code name the agreement.

    Registered for the exact exception class, so it wins over the service's generic
    ``HTTPException`` handler. Call before the app starts serving.
    """

    async def handle(request: Request, exception: Exception) -> JSONResponse:
        assert isinstance(exception, AgreementAcceptanceRequired)
        return JSONResponse(
            status_code=exception.status_code,
            media_type="application/problem+json",
            content={
                "type": AGREEMENT_PROBLEM_TYPE,
                "title": "Precondition Required",
                "status": exception.status_code,
                "detail": exception.detail,
                "code": AGREEMENT_PROBLEM_CODE,
                "instance": request.url.path,
                "requestId": getattr(request.state, "request_id", None),
            },
        )

    app.add_exception_handler(AgreementAcceptanceRequired, handle)


class InternalPoster(Protocol):
    """The subset of the authenticated internal service client used here."""

    async def post_json(
        self,
        path: str,
        payload: dict[str, object],
        *,
        operation: str,
        expected_statuses: Collection[int],
        request_id: str | None = None,
    ) -> Any:
        """POST to an internal operation with a scoped workload token."""


class IdentityAuthority:
    """Ask Identity for current account, session, and role status."""

    def __init__(self, client: InternalPoster, studio_id: UUID) -> None:
        self.client = client
        self.studio_id = studio_id

    async def resolve(
        self, credentials: UserCredentials, request_id: str | None = None
    ) -> Principal | None:
        """Return the active principal, None when inactive, or raise when unavailable."""
        try:
            response = await self.client.post_json(
                STATUS_PATH,
                status_request(credentials, self.studio_id),
                operation=STATUS_OPERATION,
                expected_statuses={200},
                request_id=request_id,
            )
            payload = response.json()
        except AuthorityUnavailable:
            raise
        except Exception as error:  # Any transport or status failure must fail closed.
            raise AuthorityUnavailable("Identity status check failed") from error
        return principal_from_status(payload, self.studio_id)
