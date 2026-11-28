"""Short-lived, operation-scoped workload identity claim checks."""

from __future__ import annotations

import os
from collections.abc import Collection
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Protocol
from urllib.parse import urlparse

import jwt
from jwt import PyJWKClient

from iris_security.tls import ssl_context

MAX_WORKLOAD_TOKEN_LIFETIME = timedelta(minutes=5)


@dataclass(frozen=True, slots=True)
class WorkloadOIDCSettings:
    """Trusted issuer settings for short-lived internal service tokens."""

    issuer: str
    jwks_url: str
    audience: str
    algorithms: tuple[str, ...] = ("RS256",)

    def __post_init__(self) -> None:
        if not self.issuer or not self.audience:
            raise ValueError("Workload issuer and audience must be configured")
        if urlparse(self.issuer).scheme != "https" or urlparse(self.jwks_url).scheme != "https":
            raise ValueError("Workload issuer and JWKS URLs must use HTTPS")
        if not self.algorithms or any(
            algorithm not in {"RS256", "ES256"} for algorithm in self.algorithms
        ):
            raise ValueError("Only RS256 and ES256 workload signing algorithms are supported")

    @classmethod
    def from_environment(cls) -> WorkloadOIDCSettings | None:
        """Load explicit workload token trust settings, or return None if wholly unconfigured."""
        names = (
            "WORKLOAD_OIDC_ISSUER",
            "WORKLOAD_OIDC_JWKS_URL",
            "WORKLOAD_OIDC_AUDIENCE",
        )
        values = [os.environ.get(name) for name in names]
        if not any(values):
            return None
        if any(not value for value in values):
            raise ValueError(
                "All workload OIDC issuer, JWKS URL, and audience settings are required"
            )
        return cls(
            issuer=values[0] or "",
            jwks_url=values[1] or "",
            audience=values[2] or "",
            algorithms=tuple(
                algorithm.strip()
                for algorithm in os.environ.get("WORKLOAD_OIDC_ALLOWED_ALGORITHMS", "RS256").split(
                    ","
                )
                if algorithm.strip()
            ),
        )


class WorkloadOIDCTokenVerifier:
    """Verify workload JWT signatures against an explicitly trusted OIDC issuer."""

    def __init__(
        self,
        settings: WorkloadOIDCSettings,
        jwks_client: PyJWKClient | None = None,
    ) -> None:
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
        """Verify issuer, audience, signature, and required workload-token claims."""
        signing_key = self.jwks_client.get_signing_key_from_jwt(token).key
        claims = jwt.decode(
            token,
            signing_key,
            algorithms=list(self.settings.algorithms),
            audience=self.settings.audience,
            issuer=self.settings.issuer,
            options={"require": ["exp", "iat", "sub", "iss", "aud"]},
        )
        return claims


class AccessTokenVerifier(Protocol):
    """Signature-verifying interface configured for a dedicated workload issuer/audience."""

    def verify_access_token(self, token: str) -> dict[str, object]:
        """Return claims only after issuer, audience, signature, and time validation."""


@dataclass(frozen=True, slots=True)
class WorkloadIdentity:
    """A validated service identity constrained to named internal operations."""

    service_name: str
    operations: frozenset[str]


def verify_workload_identity(
    token: str,
    verifier: AccessTokenVerifier,
    *,
    expected_service: str | Collection[str],
    operation: str,
    now: datetime | None = None,
) -> WorkloadIdentity:
    """Validate a short-lived service token and deny user/public JWTs for internal APIs."""
    claims = verifier.verify_access_token(token)
    current_time = _utc(now or datetime.now(UTC)).timestamp()
    issued_at = claims.get("iat")
    expires_at = claims.get("exp")
    allowed_services = (
        frozenset({expected_service})
        if isinstance(expected_service, str)
        else frozenset(expected_service)
    )
    token_service = claims.get("client_id")
    if (
        claims.get("token_use") != "service"
        or not isinstance(token_service, str)
        or token_service not in allowed_services
        or claims.get("sub") != f"service:{token_service}"
        or not isinstance(issued_at, int | float)
        or isinstance(issued_at, bool)
        or not isinstance(expires_at, int | float)
        or isinstance(expires_at, bool)
        or issued_at > current_time
        or expires_at <= current_time
        or expires_at - issued_at > MAX_WORKLOAD_TOKEN_LIFETIME.total_seconds()
    ):
        raise PermissionError("Invalid workload identity")

    raw_scope = claims.get("scope")
    if isinstance(raw_scope, str):
        operations = frozenset(raw_scope.split())
    elif isinstance(raw_scope, list):
        operations = frozenset(value for value in raw_scope if isinstance(value, str))
    else:
        operations = frozenset()
    if operation not in operations:
        raise PermissionError("Workload identity is not authorized for this operation")
    return WorkloadIdentity(token_service, operations)


def _utc(value: datetime) -> datetime:
    return value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)
