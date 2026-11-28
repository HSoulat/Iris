"""Provider-neutral validation for OIDC access and ID tokens."""

import hmac
import os
import time
from dataclasses import dataclass, field
from urllib.parse import urlparse

import httpx
import jwt
from iris_security.tls import ssl_context
from jwt import PyJWKClient


@dataclass(frozen=True, slots=True)
class OIDCSettings:
    """Trusted issuer and audience configuration used for token verification."""

    issuer: str
    jwks_url: str
    api_audience: str
    web_client_id: str
    algorithms: tuple[str, ...] = ("RS256",)

    def __post_init__(self) -> None:
        for name, value in (
            ("issuer", self.issuer),
            ("jwks_url", self.jwks_url),
            ("api_audience", self.api_audience),
            ("web_client_id", self.web_client_id),
        ):
            if not value:
                raise ValueError(f"{name} must be configured")
        if urlparse(self.issuer).scheme != "https" or urlparse(self.jwks_url).scheme != "https":
            raise ValueError("OIDC issuer and JWKS URLs must use HTTPS")
        if not self.algorithms or any(
            algorithm not in {"RS256", "ES256"} for algorithm in self.algorithms
        ):
            raise ValueError("Only RS256 and ES256 OIDC signing algorithms are supported")

    @classmethod
    def from_environment(cls) -> "OIDCSettings":
        """Load explicit provider-neutral trust settings from environment variables."""
        return cls(
            issuer=os.environ["OIDC_ISSUER"],
            jwks_url=os.environ["OIDC_JWKS_URL"],
            api_audience=os.environ["OIDC_API_AUDIENCE"],
            web_client_id=os.environ["OIDC_WEB_CLIENT_ID"],
            algorithms=tuple(
                algorithm.strip()
                for algorithm in os.environ.get("OIDC_ALLOWED_ALGORITHMS", "RS256").split(",")
                if algorithm.strip()
            ),
        )


class OIDCTokenVerifier:
    """Verify signed tokens against one configured issuer and explicit audiences."""

    def __init__(self, settings: OIDCSettings, jwks_client: PyJWKClient | None = None) -> None:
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
        """Verify API audience, signature, issuer, and required time/identity claims."""
        return self._decode(token, self.settings.api_audience)

    def verify_id_token(self, token: str, expected_nonce: str) -> dict[str, object]:
        """Verify a web sign-in ID token and its one-time OIDC nonce."""
        claims = self._decode(token, self.settings.web_client_id)
        nonce = claims.get("nonce")
        if not isinstance(nonce, str) or not hmac.compare_digest(nonce, expected_nonce):
            raise jwt.InvalidTokenError("ID token nonce is invalid")
        audiences = claims.get("aud")
        if isinstance(audiences, list) and len(audiences) > 1:
            if claims.get("azp") != self.settings.web_client_id:
                raise jwt.InvalidTokenError("ID token authorized party is invalid")
        return claims

    def _decode(self, token: str, audience: str) -> dict[str, object]:
        signing_key = self.jwks_client.get_signing_key_from_jwt(token).key
        claims = jwt.decode(
            token,
            signing_key,
            algorithms=list(self.settings.algorithms),
            audience=audience,
            issuer=self.settings.issuer,
            options={"require": ["exp", "iat", "sub", "iss", "aud"]},
        )
        if not isinstance(claims.get("sub"), str) or not claims["sub"]:
            raise jwt.InvalidTokenError("Token subject is invalid")
        return claims


_HTTP_TIMEOUT = 5
_DISCOVERY_TTL_SECONDS = 300.0


class ProviderUnavailable(Exception):
    """The identity provider timed out, was unreachable, or answered 5xx."""


class ProviderRejected(Exception):
    """The identity provider refused the request (4xx, for example ``invalid_grant``)."""


@dataclass(frozen=True, slots=True)
class ProviderMetadata:
    """The endpoints of the provider's discovery document that web sign-in uses."""

    authorization_endpoint: str
    token_endpoint: str
    jwks_uri: str


@dataclass(frozen=True, slots=True)
class WebClientSettings:
    """Confidential web client configuration (never logged: the secret is hidden)."""

    client_secret: str = field(repr=False)
    web_origin: str
    internal_base_url: str | None = None

    @classmethod
    def from_environment(cls) -> "WebClientSettings | None":
        """None when web sign-in is not configured (no ``IRIS_WEB_ORIGIN``).

        Raises ``ValueError`` when it is configured but ``OIDC_WEB_CLIENT_SECRET`` is missing.
        """
        origin = os.environ.get("IRIS_WEB_ORIGIN", "").rstrip("/")
        if not origin:
            return None
        secret = os.environ.get("OIDC_WEB_CLIENT_SECRET", "")
        if not secret:
            raise ValueError("OIDC_WEB_CLIENT_SECRET must be set when IRIS_WEB_ORIGIN is set")
        internal = os.environ.get("OIDC_INTERNAL_BASE_URL", "").rstrip("/") or None
        return cls(client_secret=secret, web_origin=origin, internal_base_url=internal)


class _FetchedJWKS:
    """Signing-key lookup over an already fetched JWKS (the fetch itself is async)."""

    def __init__(self, document: object) -> None:
        try:
            self._keys = jwt.PyJWKSet.from_dict(document).keys  # type: ignore[arg-type]
        except (jwt.PyJWTError, AttributeError, TypeError, ValueError) as error:
            raise jwt.InvalidTokenError("JWKS is invalid") from error

    def get_signing_key_from_jwt(self, token: str) -> jwt.PyJWK:
        kid = jwt.get_unverified_header(token).get("kid")
        for key in self._keys:
            if key.key_id == kid:
                return key
        raise jwt.InvalidTokenError("No signing key matches the token")


class OIDCWebClient:
    """Authorization-code client of the browser flow: discovery, code exchange, ID token check.

    Every outbound call uses a 5 s timeout. Tokens and the client secret are never logged.
    """

    def __init__(
        self,
        settings: OIDCSettings,
        *,
        client_secret: str,
        redirect_uri: str,
        http: httpx.AsyncClient,
        internal_base_url: str | None = None,
    ) -> None:
        self._settings = settings
        self._client_secret = client_secret
        self._redirect_uri = redirect_uri
        self._http = http
        self._internal_base_url = internal_base_url.rstrip("/") if internal_base_url else None
        self._metadata: ProviderMetadata | None = None
        self._metadata_expires_at = 0.0

    @property
    def client_id(self) -> str:
        return self._settings.web_client_id

    @property
    def redirect_uri(self) -> str:
        return self._redirect_uri

    def _internal(self, url: str) -> str:
        """Reach the provider through the in-cluster base URL when one is configured."""
        issuer = self._settings.issuer.rstrip("/")
        if self._internal_base_url and url.startswith(issuer):
            return self._internal_base_url + url[len(issuer) :]
        return url

    async def discovery(self) -> ProviderMetadata:
        """Fetch (and cache for five minutes) the provider's endpoints."""
        if self._metadata is not None and time.monotonic() < self._metadata_expires_at:
            return self._metadata
        url = self._internal(
            self._settings.issuer.rstrip("/") + "/.well-known/openid-configuration"
        )
        try:
            response = await self._http.get(url, timeout=_HTTP_TIMEOUT)
            if response.status_code != 200:
                raise ProviderUnavailable("discovery failed")
            document = response.json()
            metadata = ProviderMetadata(
                authorization_endpoint=str(document["authorization_endpoint"]),
                token_endpoint=self._internal(str(document["token_endpoint"])),
                jwks_uri=self._internal(str(document["jwks_uri"])),
            )
        except (httpx.HTTPError, ValueError, KeyError, TypeError) as error:
            raise ProviderUnavailable("discovery failed") from error
        self._metadata = metadata
        self._metadata_expires_at = time.monotonic() + _DISCOVERY_TTL_SECONDS
        return metadata

    async def exchange_code(self, code: str, code_verifier: str) -> str:
        """Trade the authorization code (with the PKCE verifier) for the ID token."""
        metadata = await self.discovery()
        try:
            response = await self._http.post(
                metadata.token_endpoint,
                data={
                    "grant_type": "authorization_code",
                    "client_id": self._settings.web_client_id,
                    "client_secret": self._client_secret,
                    "redirect_uri": self._redirect_uri,
                    "code": code,
                    "code_verifier": code_verifier,
                },
                timeout=_HTTP_TIMEOUT,
            )
        except httpx.HTTPError as error:
            raise ProviderUnavailable("token endpoint unreachable") from error
        if response.status_code >= 500:
            raise ProviderUnavailable("token endpoint failed")
        if response.status_code != 200:
            raise ProviderRejected("token endpoint refused the code")
        try:
            id_token = response.json()["id_token"]
        except (ValueError, KeyError, TypeError):
            raise ProviderRejected("token response has no ID token") from None
        if not isinstance(id_token, str) or not id_token:
            raise ProviderRejected("token response has no ID token")
        return id_token

    async def verify_id_token(self, id_token: str, nonce: str) -> dict[str, object]:
        """Fetch the JWKS and verify signature, issuer, audience, expiry, and nonce.

        Raises ``ProviderUnavailable`` when the JWKS cannot be fetched and ``jwt.PyJWTError``
        when the token is invalid.
        """
        metadata = await self.discovery()
        try:
            response = await self._http.get(metadata.jwks_uri, timeout=_HTTP_TIMEOUT)
        except httpx.HTTPError as error:
            raise ProviderUnavailable("JWKS unreachable") from error
        if response.status_code != 200:
            raise ProviderUnavailable("JWKS unavailable")
        try:
            document = response.json()
        except ValueError:
            raise ProviderUnavailable("JWKS unavailable") from None
        verifier = OIDCTokenVerifier(self._settings, _FetchedJWKS(document))  # type: ignore[arg-type]
        return verifier.verify_id_token(id_token, nonce)
