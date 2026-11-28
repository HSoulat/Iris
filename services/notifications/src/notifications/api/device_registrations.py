"""Native push device registration and notification preferences (owner of record only)."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response, status
from iris_security.authorization import Principal
from iris_security.http import require_principal
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from notifications.db import get_session
from notifications.domain.device_tokens import encrypt_token, token_digest
from notifications.models import DeviceRegistration, NotificationPreference

router = APIRouter(tags=["Notifications"])
Session = Annotated[AsyncSession, Depends(get_session)]
User = Annotated[Principal, Depends(require_principal)]
CATEGORIES = ("bookings", "waitlist", "payments", "teaching")
MANDATORY = {("teaching", "email")}  # Professor booking/cancellation email cannot be disabled.


class DeviceInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    platform: Literal["ios", "android"]
    providerToken: Annotated[str, Field(min_length=8, max_length=4096)]  # noqa: N815


class PreferenceItem(BaseModel):
    model_config = ConfigDict(extra="forbid")

    category: Literal["bookings", "waitlist", "payments", "teaching"]
    channel: Literal["push", "email"]
    enabled: bool


class PreferencesInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    preferences: Annotated[list[PreferenceItem], Field(max_length=20)]


@router.post("/devices", operation_id="registerDevice", status_code=status.HTTP_201_CREATED)
async def register_device(body: DeviceInput, principal: User, session: Session) -> dict[str, Any]:
    """Register or refresh a device; the token is encrypted and never returned or logged."""
    digest = token_digest(body.providerToken)
    device = await session.scalar(
        select(DeviceRegistration).where(DeviceRegistration.provider_token_digest == digest)
    )
    now = datetime.now(UTC)
    if device is None:
        device = DeviceRegistration(
            user_id=principal.user_id,
            platform=body.platform,
            push_provider="unselected",
            provider_token_encrypted=encrypt_token(body.providerToken),
            provider_token_digest=digest,
        )
        session.add(device)
    else:
        # A token moving to another account (shared device) is rebound to the caller.
        device.user_id = principal.user_id
        device.platform = body.platform
        device.revoked_at = None
    device.last_seen_at = now
    await session.commit()
    created = device.created_at or now
    created = created.replace(tzinfo=UTC) if created.tzinfo is None else created
    return {
        "id": str(device.id),
        "platform": device.platform,
        "createdAt": created.isoformat().replace("+00:00", "Z"),
    }


@router.delete(
    "/devices/{device_id}", operation_id="revokeDevice", status_code=status.HTTP_204_NO_CONTENT
)
async def revoke_device(device_id: UUID, principal: User, session: Session) -> Response:
    device = await session.get(DeviceRegistration, device_id)
    if device is None or device.user_id != principal.user_id:
        raise HTTPException(404, "Device not found")
    if device.revoked_at is None:
        device.revoked_at = datetime.now(UTC)
        await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/notification-preferences", operation_id="getNotificationPreferences")
async def get_preferences(principal: User, session: Session) -> dict[str, Any]:
    stored = {
        (item.category, item.channel): item.enabled
        for item in await session.scalars(
            select(NotificationPreference).where(
                NotificationPreference.user_id == principal.user_id
            )
        )
    }
    return {
        "preferences": [
            {
                "category": category,
                "channel": channel,
                "enabled": True
                if (category, channel) in MANDATORY
                else stored.get((category, channel), True),
            }
            for category in CATEGORIES
            for channel in ("push", "email")
        ]
    }


@router.put("/notification-preferences", operation_id="updateNotificationPreferences")
async def update_preferences(
    body: PreferencesInput, principal: User, session: Session
) -> dict[str, Any]:
    for item in body.preferences:
        if (item.category, item.channel) in MANDATORY and not item.enabled:
            raise HTTPException(422, "Professor booking email cannot be disabled")
        existing = await session.scalar(
            select(NotificationPreference).where(
                NotificationPreference.user_id == principal.user_id,
                NotificationPreference.category == item.category,
                NotificationPreference.channel == item.channel,
            )
        )
        if existing is None:
            session.add(
                NotificationPreference(
                    user_id=principal.user_id,
                    category=item.category,
                    channel=item.channel,
                    enabled=item.enabled,
                )
            )
        else:
            existing.enabled = item.enabled
    await session.commit()
    return await get_preferences(principal, session)
