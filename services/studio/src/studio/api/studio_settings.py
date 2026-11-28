"""Studio settings: readable by teachers, changeable by the owner only."""

from __future__ import annotations

from typing import Annotated, Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import APIRouter, Depends, HTTPException, Request
from iris_security.authorization import Action
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import select

from studio.api.bookings import Session
from studio.api.errors import PlanningProblem
from studio.api.public_catalog import get_public_studio
from studio.api.support_actions import Audit
from studio.commerce_client import CommerceFacts, CommerceUnavailable, get_commerce_facts
from studio.identity_directory import AuditUnavailable
from studio.models import Studio
from studio.security.teacher import Owner, Teacher, authorize

router = APIRouter(tags=["Content"])


class StudioPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: Annotated[str | None, Field(min_length=1, max_length=160)] = None
    description: Annotated[str | None, Field(max_length=5000)] = None
    timezone: Annotated[str | None, Field(max_length=64)] = None
    currency: Annotated[str | None, Field(pattern="^[A-Z]{3}$")] = None
    location: dict[str, Any] | None = None
    secondaryLanguageEnabled: bool | None = None  # noqa: N815

    @field_validator("timezone")
    @classmethod
    def valid_timezone(cls, value: str | None) -> str | None:
        if value is not None:
            try:
                ZoneInfo(value)
            except (ZoneInfoNotFoundError, ValueError):
                raise ValueError("timezone must be a valid IANA name") from None
        return value


@router.get("/admin/studio", operation_id="getAdminStudio")
async def get_admin_studio(principal: Teacher, session: Session) -> dict[str, Any]:
    del principal  # Any active owner or professor may read settings.
    return await get_public_studio(session)


@router.patch("/admin/studio", operation_id="updateStudio")
async def update_studio(
    body: StudioPatch,
    principal: Owner,
    session: Session,
    commerce: Annotated[CommerceFacts, Depends(get_commerce_facts)],
    audit: Audit,
    request: Request,
) -> dict[str, Any]:
    """Owner-only, with recent MFA enforced by the shared policy.

    The currency is locked once Commerce reports a payment (409 ``currency-locked``) and the
    change fails closed with 503 when Commerce cannot be asked. A time-zone change only affects
    classes created afterwards (each class keeps its own ``studio_timezone``).

    ``secondaryLanguageEnabled`` takes effect on save. A real change, in either direction, is
    written to the security log (``studio.languages_changed``) before the commit; when that
    write fails nothing changes (503). Setting the value it already has writes nothing.
    """
    await authorize(
        session, principal, own_action=Action.MANAGE_STUDIO, owner_action=Action.MANAGE_STUDIO
    )
    studio = await session.scalar(select(Studio).with_for_update())
    if studio is None:
        raise HTTPException(404, "Studio not found")
    changes = body.model_dump(exclude_unset=True, exclude_none=True)
    if not changes:
        raise HTTPException(422, "Provide at least one change")
    if "currency" in changes and changes["currency"] != studio.currency:
        try:
            locked = await commerce.payment_facts()
        except CommerceUnavailable:
            raise HTTPException(503, "Payments cannot be checked; try again shortly") from None
        if locked:
            raise PlanningProblem(
                409, "currency-locked", "currency", "The currency cannot change once payments exist"
            )
    language = changes.pop("secondaryLanguageEnabled", None)
    for field, value in changes.items():
        setattr(studio, field, value.strip() if isinstance(value, str) else value)
    try:
        if language is not None and language != studio.secondary_language_enabled:
            studio.secondary_language_enabled = language
            await audit.record_audit(
                "studio.languages_changed",
                actor_id=principal.user_id,
                request_id=str(getattr(request.state, "request_id", "") or "unknown"),
                metadata={"secondaryLanguageEnabled": 1 if language else 0},
            )
        await session.commit()
    except AuditUnavailable:
        await session.rollback()
        raise HTTPException(
            503, "The change could not be recorded in the audit trail; nothing was changed"
        ) from None
    return await get_public_studio(session)
