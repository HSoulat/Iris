"""Fake OIDC provider at the outbound HTTP boundary, plus helpers to drive the web sign-in.

``FakeProvider.handler`` is an ``httpx.MockTransport`` handler answering discovery, the token
endpoint, and the JWKS. ID tokens are signed with a test RSA key and verified by the real
``OIDCTokenVerifier``.

Interface the implementation (T013/T014, ``identity/auth/oidc.py``) must provide, and that
``web_sign_in_env`` installs on ``app.state.oidc_web_client``:

    OIDCWebClient(settings: OIDCSettings, *, client_secret: str, redirect_uri: str,
                  http: httpx.AsyncClient)
        async discovery() -> ProviderMetadata      # authorization_endpoint, token_endpoint,
                                                   # jwks_uri; GET <issuer>/.well-known/
                                                   # openid-configuration
        async exchange_code(code: str, code_verifier: str) -> str   # returns the ID token
        async verify_id_token(id_token: str, nonce: str) -> dict    # fetches the JWKS through
                                                   # ``http`` and runs OIDCTokenVerifier
    ProviderUnavailable(Exception)   # raised by the three calls on timeout/network/5xx
    ProviderRejected(Exception)      # raised by exchange_code on a 4xx (e.g. invalid_grant)

The web origin comes from ``IRIS_WEB_ORIGIN``. All calls use a 5 s timeout.
"""

from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any
from urllib.parse import parse_qs, urlparse

import httpx
import jwt
from cryptography.hazmat.primitives.asymmetric import rsa
from jwt.algorithms import RSAAlgorithm

from identity.auth.oidc import OIDCSettings
from identity.main import app

ORIGIN = "https://iris.test"
ISSUER = "https://keycloak.test/realms/iris"
CLIENT_ID = "iris-web"
REDIRECT_URI = f"{ORIGIN}/api/v1/auth/callback"
AUTHORIZATION_ENDPOINT = f"{ISSUER}/protocol/openid-connect/auth"
TOKEN_ENDPOINT = f"{ISSUER}/protocol/openid-connect/token"
JWKS_URI = f"{ISSUER}/protocol/openid-connect/certs"
AUTH_COOKIE_NAME = "__Host-iris_auth"
KID = "test-key-1"

_KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)
_OTHER_KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)


@dataclass
class FakeProvider:
    """Scriptable provider; set the ``*_fault`` attributes to simulate failures."""

    requests: list[httpx.Request] = field(default_factory=list)
    nonce: str = ""
    code_challenge: str = ""
    # Claims for the next ID token (merged over the defaults).
    claims: dict[str, Any] = field(default_factory=dict)
    sign_with_other_key: bool = False
    discovery_fault: Exception | None = None
    token_fault: Exception | None = None
    token_status: int = 200
    jwks_fault: Exception | None = None

    def id_token(self, **overrides: Any) -> str:
        now = datetime.now(UTC)
        claims: dict[str, Any] = {
            "iss": ISSUER,
            "aud": CLIENT_ID,
            "iat": now,
            "exp": now + timedelta(minutes=5),
            "nonce": self.nonce,
            **self.claims,
            **overrides,
        }
        key = _OTHER_KEY if self.sign_with_other_key else _KEY
        return jwt.encode(claims, key, algorithm="RS256", headers={"kid": KID})

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        url = str(request.url)
        if url.endswith("/.well-known/openid-configuration"):
            if self.discovery_fault:
                raise self.discovery_fault
            return httpx.Response(
                200,
                json={
                    "issuer": ISSUER,
                    "authorization_endpoint": AUTHORIZATION_ENDPOINT,
                    "token_endpoint": TOKEN_ENDPOINT,
                    "jwks_uri": JWKS_URI,
                },
            )
        if url == TOKEN_ENDPOINT:
            if self.token_fault:
                raise self.token_fault
            form = {k: v[0] for k, v in parse_qs(request.content.decode()).items()}
            if self.token_status != 200:
                return httpx.Response(self.token_status, json={"error": "invalid_grant"})
            if (
                form.get("grant_type") != "authorization_code"
                or form.get("client_id") != CLIENT_ID
                or form.get("client_secret") != "fake-client-secret"
                or form.get("redirect_uri") != REDIRECT_URI
                or not form.get("code_verifier")
                or _s256(form["code_verifier"]) != self.code_challenge
            ):
                return httpx.Response(400, json={"error": "invalid_grant"})
            return httpx.Response(
                200,
                json={"id_token": self.id_token(), "access_token": "fake", "token_type": "Bearer"},
            )
        if url == JWKS_URI:
            if self.jwks_fault:
                raise self.jwks_fault
            jwk = RSAAlgorithm.to_jwk(_KEY.public_key(), as_dict=True)
            return httpx.Response(200, json={"keys": [{**jwk, "kid": KID, "use": "sig"}]})
        return httpx.Response(404)

    def calls_to(self, url: str) -> list[httpx.Request]:
        return [r for r in self.requests if str(r.url).split("?")[0] == url]


def _s256(verifier: str) -> str:
    import base64
    import hashlib

    return (
        base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    )


@contextmanager
def web_sign_in_env(
    provider: FakeProvider, monkeypatch: Any, *, extra_env: dict[str, str] | None = None
) -> Iterator[None]:
    """Install the real ``OIDCWebClient`` on a MockTransport-backed httpx client."""
    from identity.auth.oidc import OIDCWebClient

    monkeypatch.setenv("IRIS_WEB_ORIGIN", ORIGIN)
    for name, value in (extra_env or {}).items():
        monkeypatch.setenv(name, value)
    http = httpx.AsyncClient(transport=httpx.MockTransport(provider.handler))
    settings = OIDCSettings(
        issuer=ISSUER,
        jwks_url=JWKS_URI,
        api_audience="iris-api",
        web_client_id=CLIENT_ID,
    )
    previous = getattr(app.state, "oidc_web_client", None)
    app.state.oidc_web_client = OIDCWebClient(
        settings, client_secret="fake-client-secret", redirect_uri=REDIRECT_URI, http=http
    )
    try:
        yield
    finally:
        app.state.oidc_web_client = previous


def set_cookie_header(response: httpx.Response, name: str) -> str | None:
    """The raw ``Set-Cookie`` header for ``name`` (the last one), or None."""
    found = None
    for header in response.headers.get_list("set-cookie"):
        if header.partition("=")[0] == name:
            found = header
    return found


def cookie_value(response: httpx.Response, name: str) -> str | None:
    header = set_cookie_header(response, name)
    return header.partition("=")[2].split(";", 1)[0] if header else None


def is_cleared(response: httpx.Response, name: str) -> bool:
    header = set_cookie_header(response, name)
    return header is not None and ('=""' in header or "=;" in header) and "Max-Age=0" in header


@dataclass
class Started:
    """A started sign-in: the provider redirect parameters and the binding cookie."""

    response: httpx.Response
    params: dict[str, str]
    binding: str | None

    @property
    def state(self) -> str:
        return self.params["state"]


async def start_sign_in(
    client: httpx.AsyncClient,
    provider: FakeProvider,
    *,
    mode: str | None = None,
    return_to: str | None = None,
    set_binding: bool = True,
) -> Started:
    """``GET /auth/sign-in``; arms the provider with the nonce and challenge it was given.

    ``__Host-iris_auth`` is Secure, so the cookie jar would not send it back over the test's
    plain-http base URL; this copies it into the jar by hand (like the session cookie tests).
    """
    query = {k: v for k, v in (("mode", mode), ("returnTo", return_to)) if v is not None}
    response = await client.get("/api/v1/auth/sign-in", params=query)
    assert response.status_code == 302, response.text
    location = urlparse(response.headers["location"])
    params = {k: v[0] for k, v in parse_qs(location.query).items()}
    binding = cookie_value(response, AUTH_COOKIE_NAME)
    provider.nonce = params["nonce"]
    provider.code_challenge = params["code_challenge"]
    if binding and set_binding:
        client.cookies.set(AUTH_COOKIE_NAME, binding)
    return Started(response, params, binding)


async def callback(client: httpx.AsyncClient, **query: str) -> httpx.Response:
    return await client.get("/api/v1/auth/callback", params=query)


def location_error(response: httpx.Response) -> tuple[str, dict[str, str]]:
    """Assert a redirect to ``/sign-in`` and return its path and query."""
    assert response.status_code == 302
    location = urlparse(response.headers["location"])
    assert location.netloc == "" and location.path == "/sign-in"
    return location.path, {k: v[0] for k, v in parse_qs(location.query).items()}
