"""Identity-only personal-data slice and erase step (FR-059 to FR-061, research §15 and §16)."""

from __future__ import annotations

from typing import Any
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from iris_security.http import require_service

from commerce.api.deps import Session
from commerce.domain.pass_ledger import PassLedgerError
from commerce.domain.personal_data import (
    PaymentInProgress,
    SnapshotUnavailable,
    erase_student,
    personal_data_slice,
)
from commerce.identity_client import IdentityClient

router = APIRouter()


@router.get(
    "/internal/v1/personal-data/{user_id}",
    operation_id="getCommercePersonalDataSlice",
    tags=["Internal services"],
    dependencies=[Depends(require_service("identity", operation="commerce.personal_data.read"))],
)
async def get_personal_data(user_id: UUID, session: Session) -> dict[str, Any]:
    """Return the commerce slice of one user's data to identity for the export."""
    return {"service": "commerce", "data": await personal_data_slice(session, user_id)}


@router.post(
    "/internal/v1/personal-data/{user_id}/erase",
    operation_id="eraseCommercePersonalData",
    tags=["Internal services"],
    status_code=status.HTTP_204_NO_CONTENT,
    dependencies=[Depends(require_service("identity", operation="commerce.personal_data.erase"))],
)
async def erase_personal_data(user_id: UUID, session: Session, request: Request) -> Response:
    """Idempotent erase step called by identity's account-deletion job."""
    identity = IdentityClient(getattr(request.app.state, "identity_client", None))
    try:
        await erase_student(session, user_id, identity)
        await session.commit()
    except PaymentInProgress:
        await session.rollback()
        raise HTTPException(409, "A payment is still being confirmed") from None
    except SnapshotUnavailable:
        await session.rollback()
        raise HTTPException(503, "The payer record could not be kept; retry later") from None
    except PassLedgerError as error:
        await session.rollback()
        raise HTTPException(error.status_code, error.detail) from None
    return Response(status_code=status.HTTP_204_NO_CONTENT)
