from datetime import UTC, datetime, timedelta
from unittest.mock import Mock

import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa

from identity.auth.oidc import OIDCSettings, OIDCTokenVerifier

ISSUER = "https://identity.example.test/"
API_AUDIENCE = "iris-api"
WEB_CLIENT_ID = "iris-web"


@pytest.fixture
def token_verifier() -> tuple[OIDCTokenVerifier, rsa.RSAPrivateKey]:
    private_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    jwks_client = Mock()
    jwks_client.get_signing_key_from_jwt.return_value.key = private_key.public_key()
    settings = OIDCSettings(
        issuer=ISSUER,
        jwks_url="https://identity.example.test/.well-known/jwks.json",
        api_audience=API_AUDIENCE,
        web_client_id=WEB_CLIENT_ID,
    )
    return OIDCTokenVerifier(settings, jwks_client), private_key


def _token(private_key: rsa.RSAPrivateKey, **overrides: object) -> str:
    now = datetime.now(UTC)
    claims: dict[str, object] = {
        "iss": ISSUER,
        "sub": "provider-user-123",
        "aud": API_AUDIENCE,
        "iat": now,
        "exp": now + timedelta(minutes=5),
    }
    claims.update(overrides)
    return jwt.encode(claims, private_key, algorithm="RS256")


def test_verifies_api_audience_and_rejects_wrong_audience(token_verifier) -> None:
    verifier, private_key = token_verifier
    claims = verifier.verify_access_token(_token(private_key))
    assert claims["sub"] == "provider-user-123"

    with pytest.raises(jwt.InvalidAudienceError):
        verifier.verify_access_token(_token(private_key, aud="other-api"))


def test_id_token_requires_the_matching_nonce(token_verifier) -> None:
    verifier, private_key = token_verifier
    id_token = _token(
        private_key,
        aud=WEB_CLIENT_ID,
        nonce="request-nonce",
    )
    assert verifier.verify_id_token(id_token, "request-nonce")["nonce"] == "request-nonce"

    with pytest.raises(jwt.InvalidTokenError, match="nonce"):
        verifier.verify_id_token(id_token, "different-nonce")


def test_rejects_non_https_provider_configuration() -> None:
    with pytest.raises(ValueError, match="HTTPS"):
        OIDCSettings(
            issuer="http://identity.example.test/",
            jwks_url="https://identity.example.test/keys",
            api_audience=API_AUDIENCE,
            web_client_id=WEB_CLIENT_ID,
        )


def test_rejects_unapproved_signing_algorithms() -> None:
    with pytest.raises(ValueError, match="algorithms"):
        OIDCSettings(
            issuer=ISSUER,
            jwks_url="https://identity.example.test/keys",
            api_audience=API_AUDIENCE,
            web_client_id=WEB_CLIENT_ID,
            algorithms=("none",),
        )
