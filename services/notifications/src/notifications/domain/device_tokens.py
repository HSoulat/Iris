"""Encrypt push tokens at rest; only a digest is used for lookup and deduplication."""

from __future__ import annotations

import hashlib
import os

from cryptography.fernet import Fernet


def _cipher() -> Fernet:
    key = os.environ.get("NOTIFICATIONS_TOKEN_ENCRYPTION_KEY")
    if not key:
        raise RuntimeError("NOTIFICATIONS_TOKEN_ENCRYPTION_KEY must be configured")
    return Fernet(key.encode("ascii"))


def encrypt_token(token: str) -> str:
    return _cipher().encrypt(token.encode("utf-8")).decode("ascii")


def decrypt_token(ciphertext: str) -> str:
    return _cipher().decrypt(ciphertext.encode("ascii")).decode("utf-8")


def token_digest(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()
