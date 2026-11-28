"""Voucher code encryption and keyed digest (removes risk acceptance RA-007-01)."""

import base64
from uuid import uuid4

import pytest

from commerce.voucher_crypto import (
    KEY_ENV,
    VoucherCiphertextError,
    VoucherKeyError,
    decrypt_code,
    encrypt_code,
    load_keys,
    lookup_digest,
)

OTHER_KEY = base64.b64encode(bytes(range(32))).decode()


def test_round_trip_and_format() -> None:
    row = uuid4()
    sealed = encrypt_code("SPRING15", row)
    version, key_id, payload = sealed.split(".")
    assert version == "v1" and key_id == load_keys().key_id and payload
    assert "SPRING15" not in sealed
    assert decrypt_code(sealed, row) == "SPRING15"


def test_encryption_uses_a_fresh_nonce() -> None:
    row = uuid4()
    assert encrypt_code("SPRING15", row) != encrypt_code("SPRING15", row)


def test_wrong_row_id_is_rejected() -> None:
    sealed = encrypt_code("SPRING15", uuid4())
    with pytest.raises(VoucherCiphertextError):
        decrypt_code(sealed, uuid4())


def test_tampered_ciphertext_is_rejected() -> None:
    row = uuid4()
    version, key_id, payload = encrypt_code("SPRING15", row).split(".")
    raw = bytearray(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))
    raw[-1] ^= 1
    forged = base64.urlsafe_b64encode(bytes(raw)).decode().rstrip("=")
    with pytest.raises(VoucherCiphertextError):
        decrypt_code(f"{version}.{key_id}.{forged}", row)


@pytest.mark.parametrize("value", ["", "v1", "v2.abcd.AAAA", "v1.abcd", "v1.abcd.!!!"])
def test_malformed_ciphertext_is_rejected(value: str) -> None:
    with pytest.raises(VoucherCiphertextError):
        decrypt_code(value, uuid4())


def test_unknown_key_id_is_rejected(monkeypatch: pytest.MonkeyPatch) -> None:
    row = uuid4()
    sealed = encrypt_code("SPRING15", row)
    monkeypatch.setenv(KEY_ENV, OTHER_KEY)
    with pytest.raises(VoucherCiphertextError, match="unknown key"):
        decrypt_code(sealed, row)


def test_digest_is_deterministic_and_key_dependent(monkeypatch: pytest.MonkeyPatch) -> None:
    first = lookup_digest("SPRING15")
    assert first == lookup_digest("SPRING15") and len(first) == 64
    assert first != lookup_digest("SPRING16")
    monkeypatch.setenv(KEY_ENV, OTHER_KEY)
    assert lookup_digest("SPRING15") != first


def test_subkeys_are_independent() -> None:
    keys = load_keys()
    assert keys.encryption != keys.lookup


@pytest.mark.parametrize(
    "value", [None, "", "   ", "not base64 !", base64.b64encode(b"x" * 31).decode()]
)
def test_missing_or_short_key_fails_closed(monkeypatch: pytest.MonkeyPatch, value) -> None:
    if value is None:
        monkeypatch.delenv(KEY_ENV)
    else:
        monkeypatch.setenv(KEY_ENV, value)
    with pytest.raises(VoucherKeyError):
        load_keys()
    with pytest.raises(VoucherKeyError):
        lookup_digest("SPRING15")


def test_application_startup_fails_without_the_key(monkeypatch: pytest.MonkeyPatch) -> None:
    import asyncio

    from commerce.main import app, lifespan

    monkeypatch.delenv(KEY_ENV)

    async def start() -> None:
        async with lifespan(app):
            pass

    with pytest.raises(VoucherKeyError):
        asyncio.run(start())
