"""Structured ``planning.*`` log events (feature 004, Constitution VI).

Each event carries the request ID, the actor's role, and counts or outcomes only: never class
titles, teacher or student names, emails, or cancellation reasons.
"""

from __future__ import annotations

import logging

from fastapi import Request
from iris_security.authorization import Principal, Role

logger = logging.getLogger("studio.planning")


def actor_role(principal: Principal) -> str:
    """``owner`` or ``professor``: the only roles that reach planning routes."""
    return "owner" if Role.OWNER in principal.roles else "professor"


def log_planning(
    event: str, request: Request, principal: Principal, **fields: int | str | bool
) -> None:
    """Emit one planning event; ``fields`` must be counts, kinds, or outcomes."""
    logger.info(
        event,
        extra={
            "event": event,
            "request_id": getattr(request.state, "request_id", None),
            "actor_role": actor_role(principal),
            **fields,
        },
    )
