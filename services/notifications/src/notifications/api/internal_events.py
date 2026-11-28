"""Authenticated internal endpoint for durable domain-event acceptance."""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Any
from uuid import UUID

import jwt
from fastapi import APIRouter, Depends, Header, HTTPException, Request, Response, status
from iris_events.orm import validate_event_data
from iris_security.workload import (
    WorkloadOIDCTokenVerifier,
    verify_workload_identity,
)
from jwt.exceptions import PyJWKClientError
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool

from notifications.db import get_session
from notifications.events.inbox import accept_event

router = APIRouter()
_ALLOWED_SOURCES = ("commerce", "identity", "studio")
_EVENT_ACCEPT_OPERATION = "notifications.events.accept"


class DomainEvent(BaseModel):
    """Validated internal domain-event envelope accepted from service outboxes."""

    model_config = ConfigDict(
        extra="forbid",
        populate_by_name=True,
    )

    event_id: Annotated[UUID, Field(alias="eventId")]
    event_type: Annotated[str, Field(alias="eventType", min_length=1, max_length=120)]
    aggregate_type: Annotated[str, Field(alias="aggregateType", min_length=1, max_length=80)]
    aggregate_id: Annotated[UUID, Field(alias="aggregateId")]
    aggregate_version: Annotated[int, Field(alias="aggregateVersion", ge=1, strict=True)]
    occurred_at: Annotated[datetime, Field(alias="occurredAt")]
    data: dict[str, Any] = Field(default_factory=dict)

    @field_validator("occurred_at")
    @classmethod
    def require_timezone(cls, value: datetime) -> datetime:
        if value.tzinfo is None or value.utcoffset() is None:
            raise ValueError("occurredAt must include a timezone")
        return value

    @field_validator("event_type", "aggregate_type")
    @classmethod
    def require_non_whitespace(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("Event identifiers must not be blank")
        return value

    @model_validator(mode="after")
    def enforce_safe_data(self) -> DomainEvent:
        validate_event_data(self.event_type, self.data)
        return self


async def verify_internal_call(
    request: Request,
    authorization: str | None,
    *,
    sources: tuple[str, ...],
    operation: str,
) -> None:
    """Require a signed, short-lived service token from ``sources`` scoped to ``operation``."""
    if authorization is None:
        raise _unauthorized()
    scheme, separator, token = authorization.partition(" ")
    if scheme.lower() != "bearer" or not separator or not token.strip():
        raise _unauthorized()
    verifier = getattr(request.app.state, "workload_token_verifier", None)
    if not isinstance(verifier, WorkloadOIDCTokenVerifier):
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Workload authentication is not configured",
        )
    try:
        await run_in_threadpool(
            verify_workload_identity,
            token,
            verifier,
            expected_service=sources,
            operation=operation,
        )
    except (jwt.InvalidTokenError, PermissionError):
        raise _unauthorized() from None
    except PyJWKClientError:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Workload identity keys are unavailable",
        ) from None


async def require_internal_service(
    request: Request,
    authorization: Annotated[str | None, Header()] = None,
) -> None:
    """Require a signed, short-lived service token with the event-accept operation scope."""
    await verify_internal_call(
        request, authorization, sources=_ALLOWED_SOURCES, operation=_EVENT_ACCEPT_OPERATION
    )


@router.post(
    "/internal/v1/events",
    status_code=status.HTTP_202_ACCEPTED,
    tags=["Internal services"],
    dependencies=[Depends(require_internal_service)],
)
async def accept_domain_event(
    event: DomainEvent,
    session: Annotated[AsyncSession, Depends(get_session)],
) -> Response:
    """Persist an event once and acknowledge only after its transaction commits."""
    inserted = await accept_event(session, event.model_dump(mode="json", by_alias=True))
    await session.commit()
    return Response(status_code=status.HTTP_202_ACCEPTED if inserted else status.HTTP_409_CONFLICT)


def _unauthorized() -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Invalid internal service identity",
        headers={"WWW-Authenticate": "Bearer"},
    )
