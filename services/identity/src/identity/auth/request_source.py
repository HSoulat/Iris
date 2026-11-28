"""Request origin helper shared by the rate-limited public endpoints."""

from fastapi import Request


def source_of(request: Request) -> str:
    """Client address used as the rate-limit key."""
    return request.client.host if request.client else "unknown"
