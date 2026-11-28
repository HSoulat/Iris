"""Single-use event-connection tickets and the authenticated WebSocket event stream."""

from __future__ import annotations

import asyncio
import contextlib
import hashlib
import secrets
from datetime import UTC, datetime, timedelta
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Request, Response, WebSocket, WebSocketDisconnect
from iris_security.authorization import Principal
from iris_security.http import optional_principal
from iris_security.principal import enforce_agreement_gate
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from notifications import db
from notifications.db import get_session
from notifications.domain.live_hub import Connection, hub
from notifications.models import RealtimeTicket

router = APIRouter(tags=["Notifications"])
TICKET_TTL = timedelta(seconds=30)
_AUTH_TIMEOUT_SECONDS = 10
_PRIVILEGED_MAX_CONNECTION = timedelta(minutes=15)


def _digest(ticket: str) -> str:
    return hashlib.sha256(ticket.encode("utf-8")).hexdigest()


@router.post("/realtime-tickets", operation_id="createRealtimeTicket", status_code=201)
async def create_realtime_ticket(
    request: Request,
    response: Response,
    session: Annotated[AsyncSession, Depends(get_session)],
    principal: Annotated[Principal | None, Depends(optional_principal)],
) -> dict[str, Any]:
    """Anonymous tickets are public-only; authenticated tickets carry the user's current roles.

    A signed-in student who owes the end-user agreement gets 428 (FR-063); signed-out visitors
    keep their public-only ticket.
    """
    if principal is not None:
        enforce_agreement_gate(principal, request)
    ticket = secrets.token_urlsafe(32)
    expires_at = datetime.now(UTC) + TICKET_TTL
    session.add(
        RealtimeTicket(
            ticket_digest=_digest(ticket),
            user_id=principal.user_id if principal else None,
            roles=",".join(sorted(principal.roles)) if principal else "",
            expires_at=expires_at,
        )
    )
    await session.commit()
    response.headers["Cache-Control"] = "no-store"
    return {"ticket": ticket, "expiresAt": expires_at.isoformat().replace("+00:00", "Z")}


@router.websocket("/events")
async def event_stream(websocket: WebSocket) -> None:
    """Authenticate with the first frame, then receive authorized change hints only."""
    await websocket.accept()
    try:
        first = await asyncio.wait_for(websocket.receive_json(), _AUTH_TIMEOUT_SECONDS)
    except (TimeoutError, WebSocketDisconnect, ValueError):
        await _close(websocket, 4401)
        return
    if not isinstance(first, dict) or first.get("type") != "authenticate":
        await _close(websocket, 4401)
        return
    connection = await _consume_ticket(websocket, str(first.get("ticket", "")))
    if connection is None:
        await _close(websocket, 4401)
        return

    hub.connections.add(connection)
    await websocket.send_json({"type": "ready", "protocolVersion": 1})
    privileged = bool(connection.roles & {"owner", "professor"})
    deadline = datetime.now(UTC) + _PRIVILEGED_MAX_CONNECTION if privileged else None
    try:
        while True:
            timeout = max((deadline - datetime.now(UTC)).total_seconds(), 0) if deadline else None
            try:
                frame = await asyncio.wait_for(websocket.receive_json(), timeout)
            except TimeoutError:
                # Privileged sessions must re-authenticate; the client reconnects with a new ticket.
                await _close(websocket, 4401)
                return
            # Only pong frames are meaningful; nothing a client sends is a command.
            if not isinstance(frame, dict) or frame.get("type") != "pong":
                continue
    except (WebSocketDisconnect, ValueError):
        pass
    finally:
        hub.connections.discard(connection)


async def _consume_ticket(websocket: WebSocket, ticket: str) -> Connection | None:
    if not ticket or db.session_factory is None:
        return None
    async with db.session_factory() as session:
        record = await session.scalar(
            select(RealtimeTicket)
            .where(RealtimeTicket.ticket_digest == _digest(ticket))
            .with_for_update()
        )
        now = datetime.now(UTC)
        if record is None or record.consumed_at is not None:
            return None
        expires = record.expires_at
        expires = expires.replace(tzinfo=UTC) if expires.tzinfo is None else expires
        if expires <= now:
            return None
        record.consumed_at = now
        await session.commit()
        roles = frozenset(role for role in record.roles.split(",") if role)
        return Connection(websocket=websocket, user_id=record.user_id, roles=roles)


async def _close(websocket: WebSocket, code: int) -> None:
    with contextlib.suppress(Exception):
        await websocket.close(code=code)
