"""Feature 014 (T008): pure helpers of the web sign-in (state, nonce, PKCE, return target, amr).

Names the implementation (T013, in ``identity/auth/web_sign_in.py``) must provide:

- ``new_state() -> str`` and ``new_nonce() -> str``: 32 random bytes, base64url, no padding.
- ``new_code_verifier() -> str``: PKCE verifier of 43-128 characters from the unreserved set.
- ``code_challenge(verifier: str) -> str``: S256, base64url without padding.
- ``digest(value: str) -> str``: hex SHA-256 (stored for ``state`` and the binding cookie).
- ``safe_return_to(value: str | None) -> str``: same-origin path only, max 2048 chars,
  otherwise ``"/"`` (same rule as the client's ``safeReturnTo``).
- ``has_second_factor(amr: object) -> bool``: true when ``amr`` is a list containing ``otp``
  or ``recovery`` (spike S1).
"""

import base64
import hashlib
import re

import pytest

from identity.auth import web_sign_in as ws

RECOVERY_CODE_AMR = "recovery"  # confirmed by spike S1
BASE64URL = re.compile(r"^[A-Za-z0-9_-]+$")


@pytest.mark.parametrize("factory", ["new_state", "new_nonce"])
def test_state_and_nonce_are_32_random_bytes_base64url(factory: str) -> None:
    values = {getattr(ws, factory)() for _ in range(20)}
    assert len(values) == 20
    for value in values:
        assert BASE64URL.match(value)
        assert len(base64.urlsafe_b64decode(value + "=")) == 32


def test_code_verifier_length_and_alphabet() -> None:
    for _ in range(20):
        verifier = ws.new_code_verifier()
        assert 43 <= len(verifier) <= 128
        assert re.match(r"^[A-Za-z0-9._~-]+$", verifier)
    assert ws.new_code_verifier() != ws.new_code_verifier()


def test_code_challenge_is_s256_of_the_verifier() -> None:
    # RFC 7636 appendix B example.
    assert (
        ws.code_challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")
        == "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
    )
    verifier = ws.new_code_verifier()
    expected = (
        base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    )
    assert ws.code_challenge(verifier) == expected


def test_digest_is_hex_sha256() -> None:
    assert ws.digest("abc") == hashlib.sha256(b"abc").hexdigest()


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        ("/schedule", "/schedule"),
        ("/bookings?tab=past#top", "/bookings?tab=past#top"),
        ("/", "/"),
        (None, "/"),
        ("", "/"),
        ("https://evil.example/x", "/"),
        ("//evil.example/x", "/"),
        ("/\\evil.example", "/"),
        ("\\\\evil.example", "/"),
        ("javascript:alert(1)", "/"),
        ("schedule", "/"),
        ("/ok\nSet-Cookie: x=1", "/"),
        ("/" + "a" * 2047, "/" + "a" * 2047),
        ("/" + "a" * 2048, "/"),
    ],
)
def test_safe_return_to(value: str | None, expected: str) -> None:
    assert ws.safe_return_to(value) == expected


@pytest.mark.parametrize(
    ("amr", "expected"),
    [
        (["pwd", "otp"], True),
        (["otp"], True),
        ([RECOVERY_CODE_AMR], True),
        (["pwd", "recovery"], True),
        (["pwd"], False),
        ([], False),  # staff skipped the second factor (optional mode)
        (None, False),
        ("otp", False),  # not a list: never trust a malformed claim
        (["OTP"], False),
    ],
)
def test_amr_to_second_factor(amr: object, expected: bool) -> None:
    assert ws.has_second_factor(amr) is expected
