"""Identity-only personal-data slice and erase step (FR-059 to FR-061, research §15 and §16)."""

from __future__ import annotations

from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response, status
from iris_security.http import require_service
from sqlalchemy.ext.asyncio import AsyncSession

from studio.db import get_session
from studio.domain.bookings import BookingError
from studio.domain.personal_data import erase_student, personal_data_slice

Session = Annotated[AsyncSession, Depends(get_session)]
internal_router = APIRouter()


@internal_router.get(
    "/internal/v1/personal-data/{user_id}",
    operation_id="getStudioPersonalDataSlice",
    tags=["Internal services"],
    dependencies=[Depends(require_service("identity", operation="studio.personal_data.read"))],
)
async def get_personal_data(user_id: UUID, session: Session) -> dict[str, Any]:
    """Return the studio slice of one user's data to identity for the export."""
    return {"service": "studio", "data": await personal_data_slice(session, user_id)}


@internal_router.post(
    "/internal/v1/personal-data/{user_id}/erase",
    operation_id="eraseStudioPersonalData",
    tags=["Internal services"],
    status_code=status.HTTP_204_NO_CONTENT,
    dependencies=[Depends(require_service("identity", operation="studio.personal_data.erase"))],
)
async def erase_personal_data(user_id: UUID, session: Session) -> Response:
    """Idempotent erase step called by identity's account-deletion job."""
    try:
        await erase_student(session, user_id)
        await session.commit()
    except BookingError as error:
        await session.rollback()
        raise HTTPException(error.status_code, error.detail) from None
    return Response(status_code=status.HTTP_204_NO_CONTENT)
