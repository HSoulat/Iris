"""Authenticated HTTP delivery for internal Iris service operations."""

import os
import re
import time
from collections.abc import Collection
from typing import Protocol
from urllib.parse import urlsplit
from uuid import uuid4

import httpx
from iris_observability.http import request_context_headers

_INTERNAL_PATH = re.compile(r"/internal/v1/[A-Za-z0-9._~/-]+\Z")


class AccessTokenProvider(Protocol):
    """Provider-neutral source for short-lived, operation-scoped workload tokens."""

    async def get_access_token(self, audience: str, operation: str) -> str:
        """Return a token authorized only for the requested internal operation."""


class AuthenticatedServiceClient:
    """POST JSON to a fixed HTTPS service using an operation-scoped workload token."""

    def __init__(
        self,
        *,
        base_url: str,
        audience: str,
        token_provider: AccessTokenProvider,
        http_client: httpx.AsyncClient,
    ) -> None:
        parsed_url = urlsplit(base_url)
        if (
            parsed_url.scheme != "https"
            or not parsed_url.hostname
            or parsed_url.username is not None
            or parsed_url.password is not None
            or parsed_url.path not in {"", "/"}
            or parsed_url.query
            or parsed_url.fragment
        ):
            raise ValueError(
                "Internal service base_url must be an HTTPS origin without credentials or path"
            )
        if not audience.strip():
            raise ValueError("Internal service audience is required")
        self.base_url = base_url.rstrip("/")
        self.audience = audience
        self.token_provider = token_provider
        self.http_client = http_client

    async def post_json(
        self,
        path: str,
        payload: dict[str, object],
        *,
        operation: str,
        expected_statuses: Collection[int],
        request_id: str | None = None,
    ) -> httpx.Response:
        """Send a scoped, authenticated internal request and validate its response status."""
        return await self._send(
            "POST",
            path,
            payload,
            operation=operation,
            expected_statuses=expected_statuses,
            request_id=request_id,
        )

    async def get_json(
        self,
        path: str,
        *,
        operation: str,
        expected_statuses: Collection[int],
        request_id: str | None = None,
    ) -> httpx.Response:
        """GET an internal resource with the same scoped token and status validation."""
        return await self._send(
            "GET",
            path,
            None,
            operation=operation,
            expected_statuses=expected_statuses,
            request_id=request_id,
        )

    async def _send(
        self,
        method: str,
        path: str,
        payload: dict[str, object] | None,
        *,
        operation: str,
        expected_statuses: Collection[int],
        request_id: str | None,
    ) -> httpx.Response:
        if not _INTERNAL_PATH.fullmatch(path) or ".." in path:
            raise ValueError("Internal service path must be a versioned internal API path")
        if not operation.strip():
            raise ValueError("Internal service operation is required")
        token = await self.token_provider.get_access_token(self.audience, operation)
        if (
            not isinstance(token, str)
            or not token.strip()
            or any(character.isspace() for character in token)
        ):
            raise ValueError("Workload token provider returned an invalid token")
        headers = request_context_headers(request_id or str(uuid4()))
        headers["Authorization"] = f"Bearer {token}"
        response = await self.http_client.request(
            method,
            f"{self.base_url}{path}",
            json=payload,
            headers=headers,
        )
        if response.status_code not in expected_statuses:
            response.raise_for_status()
            raise RuntimeError(f"Unexpected internal response status: {response.status_code}")
        return response


class ClientCredentialsTokenProvider:
    """Obtain operation-scoped workload tokens with the OAuth 2.0 client-credentials grant.

    Tokens are cached per audience/operation until shortly before expiry. The client secret
    is injected at runtime and never logged.
    """

    _REFRESH_MARGIN_SECONDS = 30

    def __init__(
        self,
        *,
        token_url: str,
        client_id: str,
        client_secret: str,
        http_client: httpx.AsyncClient,
    ) -> None:
        if urlsplit(token_url).scheme != "https":
            raise ValueError("Workload token URL must use HTTPS")
        if not client_id or not client_secret:
            raise ValueError("Workload client credentials are required")
        self.token_url = token_url
        self.client_id = client_id
        self._client_secret = client_secret
        self.http_client = http_client
        self._cache: dict[tuple[str, str], tuple[str, float]] = {}

    async def get_access_token(self, audience: str, operation: str) -> str:
        """Return a cached or freshly issued token limited to one internal operation."""
        now = time.monotonic()
        cached = self._cache.get((audience, operation))
        if cached is not None and cached[1] > now:
            return cached[0]
        response = await self.http_client.post(
            self.token_url,
            data={"grant_type": "client_credentials", "audience": audience, "scope": operation},
            auth=(self.client_id, self._client_secret),
        )
        response.raise_for_status()
        payload = response.json()
        token = payload.get("access_token") if isinstance(payload, dict) else None
        expires_in = payload.get("expires_in", 60) if isinstance(payload, dict) else 0
        if not isinstance(token, str) or not token or not isinstance(expires_in, int | float):
            raise ValueError("Workload token endpoint returned an invalid response")
        self._cache[(audience, operation)] = (
            token,
            now + max(0.0, float(expires_in) - self._REFRESH_MARGIN_SECONDS),
        )
        return token

    @classmethod
    def from_environment(
        cls, http_client: httpx.AsyncClient
    ) -> "ClientCredentialsTokenProvider | None":
        """Build from WORKLOAD_TOKEN_URL/CLIENT_ID/CLIENT_SECRET, or None if unconfigured."""
        url = os.environ.get("WORKLOAD_TOKEN_URL")
        client_id = os.environ.get("WORKLOAD_CLIENT_ID")
        secret = os.environ.get("WORKLOAD_CLIENT_SECRET")
        if not (url or client_id or secret):
            return None
        return cls(
            token_url=url or "",
            client_id=client_id or "",
            client_secret=secret or "",
            http_client=http_client,
        )


def internal_client_from_environment(
    prefix: str,
    token_provider: AccessTokenProvider | None,
    http_client: httpx.AsyncClient,
) -> AuthenticatedServiceClient | None:
    """Build a client from <PREFIX>_INTERNAL_URL and <PREFIX>_INTERNAL_AUDIENCE, if set."""
    base_url = os.environ.get(f"{prefix}_INTERNAL_URL")
    audience = os.environ.get(f"{prefix}_INTERNAL_AUDIENCE")
    if not base_url or not audience or token_provider is None:
        return None
    return AuthenticatedServiceClient(
        base_url=base_url,
        audience=audience,
        token_provider=token_provider,
        http_client=http_client,
    )
