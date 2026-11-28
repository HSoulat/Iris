"""Notifications-only read of the studio's language setting (feature 007, FR-057)."""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, Depends
from iris_security.http import require_service
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from studio.db import get_session
from studio.models import Studio

Session = Annotated[AsyncSession, Depends(get_session)]
internal_router = APIRouter()


@internal_router.get(
    "/internal/v1/studio/language-settings",
    operation_id="getStudioLanguageSettings",
    tags=["Internal services"],
    dependencies=[
        Depends(require_service("notifications", operation="studio.language_settings.read"))
    ],
)
async def get_language_settings(session: Session) -> dict[str, Any]:
    """Return the main language and whether English is on, so notifications can pick a language."""
    enabled = (await session.execute(select(Studio.secondary_language_enabled))).scalars().first()
    return {
        "defaultLanguage": "fr",
        "secondaryLanguageEnabled": True if enabled is None else enabled,
    }
