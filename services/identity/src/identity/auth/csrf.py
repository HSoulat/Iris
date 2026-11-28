"""Double-submit CSRF token validation for browser sessions."""

import hashlib
import hmac


def csrf_token_digest(token: str) -> str:
    """Return the one-way digest persisted for a browser CSRF token."""
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def validate_csrf_token(persisted_digest: str | None, submitted_token: str | None) -> bool:
    """Compare a submitted CSRF token without storing or comparing raw secrets."""
    if not persisted_digest or not submitted_token:
        return False
    submitted_digest = csrf_token_digest(submitted_token)
    return hmac.compare_digest(persisted_digest, submitted_digest)
