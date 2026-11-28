"""Owner-only VAT setting: current value, history, and append-only changes (FR-053)."""

from __future__ import annotations

import logging
from datetime import UTC, datetime
from typing import Annotated, Any, Literal

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select

from commerce.api.deps import Session, iso
from commerce.api.passes import AnyUser
from commerce.api.problems import TypedProblem, forbidden
from commerce.domain.vat import current_setting
from commerce.identity_client import AuditUnavailable, IdentityClient
from commerce.models import VatSetting
from commerce.security.authorization import Action, ResourceScope, is_authorized

router = APIRouter(tags=["Commerce"])
logger = logging.getLogger(__name__)


class VatSettingInput(BaseModel):
    """Range checks live in the handler so each failure has its own stable problem type."""

    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    status: Literal["exempt", "registered"]
    rate_bp: Annotated[int | None, Field(alias="rateBp")] = None


def _require_owner(principal) -> None:
    """Owner with recent MFA only (MANAGE_STUDIO); everyone else is denied."""
    if not is_authorized(
        principal, Action.MANAGE_STUDIO, ResourceScope(studio_id=principal.studio_id)
    ):
        raise forbidden(
            principal,
            Action.MANAGE_STUDIO,
            ResourceScope(studio_id=principal.studio_id),
            "Only the owner can manage the VAT setting",
        )


def vat_response(setting: VatSetting) -> dict[str, Any]:
    """Serialize the VatSetting contract shape."""
    return {
        "status": setting.status,
        "rateBp": setting.rate_bp,
        "effectiveFrom": iso(setting.effective_from),
    }


@router.get("/admin/vat-setting", operation_id="getVatSetting")
async def get_vat_setting(principal: AnyUser, session: Session) -> dict[str, Any]:
    """Return the setting in force and the full history, newest first."""
    _require_owner(principal)
    current = await current_setting(session)
    history = await session.scalars(
        select(VatSetting).order_by(VatSetting.effective_from.desc(), VatSetting.created_at.desc())
    )
    return {"current": vat_response(current), "history": [vat_response(row) for row in history]}


@router.put("/admin/vat-setting", operation_id="setVatSetting")
async def set_vat_setting(
    body: VatSettingInput, principal: AnyUser, session: Session, request: Request
) -> dict[str, Any]:
    """Append a setting effective now; earlier payments, refunds, and reports keep theirs."""
    _require_owner(principal)
    if body.status == "registered":
        if body.rate_bp is None:
            raise TypedProblem(422, "vat-rate-required", "A VAT rate is required when registered.")
        if not 1 <= body.rate_bp <= 10_000:
            raise TypedProblem(
                422, "vat-rate-invalid", "The VAT rate must be between 1 and 10,000 basis points."
            )
    elif body.rate_bp is not None:
        raise TypedProblem(422, "vat-rate-not-allowed", "An exempt studio has no VAT rate.")

    now = datetime.now(UTC)
    previous = await current_setting(session, now)
    metadata: dict[str, str | int] = {
        "status": body.status,
        "previous_status": previous.status,
    }
    if body.rate_bp is not None:
        metadata["rate_bp"] = body.rate_bp
    if previous.rate_bp is not None:
        metadata["previous_rate_bp"] = previous.rate_bp
    # Audit first: when identity cannot record the change, nothing changes (FR-034).
    try:
        await IdentityClient(getattr(request.app.state, "identity_client", None)).record_audit(
            "settings.vat_changed",
            actor_id=principal.user_id,
            request_id=getattr(request.state, "request_id", "unknown"),
            metadata=metadata,
        )
    except AuditUnavailable:
        logger.warning("vat_setting_audit_unavailable")
        raise HTTPException(503, "The change could not be recorded; try again") from None

    setting = VatSetting(
        status=body.status,
        rate_bp=body.rate_bp,
        effective_from=now,
        set_by_user_id=principal.user_id,
    )
    session.add(setting)
    await session.commit()
    logger.info("vat_setting_changed", extra={"status": body.status, "rate_bp": body.rate_bp})
    return vat_response(setting)
