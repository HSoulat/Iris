"""Encryption and lookup digests for voucher codes at rest.

One master secret, ``COMMERCE_VOUCHER_CODE_KEY`` (base64 of at least 32 random bytes), yields
two independent subkeys through HKDF-SHA256: an AES-256-GCM key that encrypts the code and an
HMAC-SHA256 key that produces the ``code_digest`` used for redemption and uniqueness checks.

A stored ciphertext reads ``v1.<key-id>.<base64url(nonce || ciphertext+tag)>``. The key id is
the first 4 bytes (hex) of the SHA-256 of the encryption subkey, so a later key rotation can
tell which key sealed a value. The voucher row id is bound as associated data, so a ciphertext
copied to another row fails to decrypt. Neither the key nor a code is ever logged.
"""

from __future__ import annotations

import base64
import binascii
import hashlib
import hmac
import os
from dataclasses import dataclass
from functools import lru_cache
from uuid import UUID

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

KEY_ENV = "COMMERCE_VOUCHER_CODE_KEY"
MIN_KEY_BYTES = 32
_VERSION = "v1"
_NONCE_BYTES = 12
_ENC_INFO = b"iris/commerce/voucher-code/aes-256-gcm/v1"
_LOOKUP_INFO = b"iris/commerce/voucher-code/hmac-sha256/v1"


class VoucherKeyError(RuntimeError):
    """The voucher code key is missing or malformed (the service fails closed)."""


class VoucherCiphertextError(ValueError):
    """A stored voucher ciphertext is malformed, tampered with, or sealed by an unknown key."""


@dataclass(frozen=True, slots=True)
class VoucherKeys:
    """The derived subkeys and the id of the encryption key."""

    encryption: bytes
    lookup: bytes
    key_id: str


def _derive(master: bytes, info: bytes) -> bytes:
    return HKDF(algorithm=hashes.SHA256(), length=32, salt=None, info=info).derive(master)


@lru_cache(maxsize=4)
def _keys_for(encoded: str) -> VoucherKeys:
    try:
        master = base64.b64decode(
            encoded.strip().replace("-", "+").replace("_", "/"), validate=True
        )
    except (binascii.Error, ValueError):
        raise VoucherKeyError(f"{KEY_ENV} must be base64") from None
    if len(master) < MIN_KEY_BYTES:
        raise VoucherKeyError(f"{KEY_ENV} must decode to at least {MIN_KEY_BYTES} bytes")
    encryption = _derive(master, _ENC_INFO)
    return VoucherKeys(
        encryption=encryption,
        lookup=_derive(master, _LOOKUP_INFO),
        key_id=hashlib.sha256(encryption).hexdigest()[:8],
    )


def load_keys() -> VoucherKeys:
    """Derive the subkeys from the environment; raises :class:`VoucherKeyError` when unusable."""
    encoded = os.environ.get(KEY_ENV, "")
    if not encoded.strip():
        raise VoucherKeyError(f"{KEY_ENV} must be configured")
    return _keys_for(encoded)


def lookup_digest(normalized_code: str) -> str:
    """HMAC-SHA256 (hex) of a normalized code under the lookup subkey."""
    return hmac.new(load_keys().lookup, normalized_code.encode("utf-8"), "sha256").hexdigest()


def encrypt_code(normalized_code: str, voucher_id: UUID) -> str:
    """Seal a normalized code for the voucher row ``voucher_id``."""
    keys = load_keys()
    nonce = os.urandom(_NONCE_BYTES)
    sealed = AESGCM(keys.encryption).encrypt(
        nonce, normalized_code.encode("utf-8"), voucher_id.bytes
    )
    payload = base64.urlsafe_b64encode(nonce + sealed).decode("ascii").rstrip("=")
    return f"{_VERSION}.{keys.key_id}.{payload}"


def decrypt_code(ciphertext: str, voucher_id: UUID) -> str:
    """Open a stored ciphertext; raises :class:`VoucherCiphertextError` when it does not verify."""
    keys = load_keys()
    parts = ciphertext.split(".")
    if len(parts) != 3 or parts[0] != _VERSION:
        raise VoucherCiphertextError("unsupported voucher ciphertext format")
    if parts[1] != keys.key_id:
        raise VoucherCiphertextError("voucher ciphertext was sealed with an unknown key")
    try:
        raw = base64.urlsafe_b64decode(parts[2] + "=" * (-len(parts[2]) % 4))
    except (binascii.Error, ValueError):
        raise VoucherCiphertextError("malformed voucher ciphertext") from None
    if len(raw) <= _NONCE_BYTES:
        raise VoucherCiphertextError("malformed voucher ciphertext")
    try:
        plain = AESGCM(keys.encryption).decrypt(
            raw[:_NONCE_BYTES], raw[_NONCE_BYTES:], voucher_id.bytes
        )
    except InvalidTag:
        raise VoucherCiphertextError("voucher ciphertext failed verification") from None
    return plain.decode("utf-8")
