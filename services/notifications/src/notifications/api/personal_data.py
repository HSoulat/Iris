"""Identity-only personal-data slice and erase step (FR-059, FR-060, research §15 and §16)."""

from __future__ import annotations

from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Depends, Response, status
from iris_security.http import require_service
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from notifications.db import get_session
from notifications.models import DeviceRegistration, NotificationDelivery, NotificationPreference

router = APIRouter()
Session = Annotated[AsyncSession, Depends(get_session)]


@router.get(
    "/internal/v1/personal-data/{user_id}",
    operation_id="getNotificationsPersonalDataSlice",
    tags=["Internal services"],
    dependencies=[
        Depends(require_service("identity", operation="notifications.personal_data.read"))
    ],
)
async def get_personal_data(user_id: UUID, session: Session) -> dict[str, Any]:
    """Preferences and registered devices; push tokens are never returned."""
    preferences = await session.scalars(
        select(NotificationPreference)
        .where(NotificationPreference.user_id == user_id)
        .order_by(NotificationPreference.category, NotificationPreference.channel)
    )
    devices = await session.scalars(
        select(DeviceRegistration)
        .where(DeviceRegistration.user_id == user_id)
        .order_by(DeviceRegistration.created_at, DeviceRegistration.id)
    )
    return {
        "service": "notifications",
        "data": {
            "preferences": [
                {"category": item.category, "channel": item.channel, "enabled": item.enabled}
                for item in preferences
            ],
            "devices": [
                {
                    "id": str(item.id),
                    "platform": item.platform,
                    "pushProvider": item.push_provider,
                    "registeredAt": item.created_at.isoformat(),
                    "lastSeenAt": item.last_seen_at.isoformat(),
                    "revokedAt": item.revoked_at.isoformat() if item.revoked_at else None,
                }
                for item in devices
            ],
        },
    }


@router.post(
    "/internal/v1/personal-data/{user_id}/erase",
    operation_id="eraseNotificationsPersonalData",
    tags=["Internal services"],
    status_code=status.HTTP_204_NO_CONTENT,
    dependencies=[
        Depends(require_service("identity", operation="notifications.personal_data.erase"))
    ],
)
async def erase_personal_data(user_id: UUID, session: Session) -> Response:
    """Delete preferences, devices, and pending deliveries; repeating it changes nothing."""
    await session.execute(
        delete(NotificationPreference).where(NotificationPreference.user_id == user_id)
    )
    await session.execute(delete(DeviceRegistration).where(DeviceRegistration.user_id == user_id))
    await session.execute(
        delete(NotificationDelivery).where(
            NotificationDelivery.recipient_user_id == user_id,
            NotificationDelivery.status == "pending",
        )
    )
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
