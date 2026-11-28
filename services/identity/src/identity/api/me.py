"""Student privacy routes: personal data export and account deletion (FR-059 to FR-062).

Both sit behind the agreement gate like every identity student operation (research §24), so a
student who owes the latest agreement gets 428 here until they accept it.
"""

from __future__ import annotations

import json
import logging
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Query, Request, Response, status
from iris_security.authorization import Principal
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.ext.asyncio import AsyncSession

from identity.api.problems import CodedProblem
from identity.api.student_accounts import _unauthorized
from identity.auth.principal import require_principal
from identity.auth.web_sessions import clear_session_cookie
from identity.db import get_session
from identity.domain import account_deletion, data_export
from identity.domain.security_audit import record_audit
from identity.models.accounts import User
from identity.observability import data_exports

router = APIRouter(tags=["Identity and security"])
logger = logging.getLogger(__name__)
CurrentPrincipal = Annotated[Principal, Depends(require_principal)]
Session = Annotated[AsyncSession, Depends(get_session)]


async def _active_user(principal: Principal, session: AsyncSession) -> User:
    user = await session.get(User, principal.user_id)
    if user is None or user.status != "active":
        raise _unauthorized()
    return user


@router.get(
    "/me/data-export",
    operation_id="downloadMyData",
    responses={200: {"content": {"application/json": {}, "application/pdf": {}}}},
)
async def download_my_data(
    format: Annotated[Literal["json", "pdf"], Query()],
    principal: CurrentPrincipal,
    session: Session,
    request: Request,
) -> Response:
    """The student's data from every service, as JSON or a PDF in their language (not stored)."""
    user = await _active_user(principal, session)
    if await data_export.recent_export_count(session, user.id) >= data_export.LIMIT:
        data_exports.labels(format=format, outcome="rate_limited").inc()
        raise CodedProblem(
            status.HTTP_429_TOO_MANY_REQUESTS,
            "privacy.export_rate_limited",
            "Too many exports. Please try again later.",
            headers={"Retry-After": str(int(data_export.WINDOW.total_seconds()))},
        )
    request_id = getattr(request.state, "request_id", None)
    clients = {
        service: getattr(request.app.state, f"{service}_client", None)
        for service in data_export.SLICE_SERVICES
    }
    try:
        slices = await data_export.fetch_slices(clients, user.id, request_id=request_id)
    except data_export.SliceUnavailable as error:
        logger.warning("Data export slice unavailable", extra={"service": str(error)})
        data_exports.labels(format=format, outcome="unavailable").inc()
        raise CodedProblem(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            "privacy.export_unavailable",
            "Your data could not be collected right now. Please try again later.",
        ) from None
    document = await data_export.build_document(session, user, slices)
    await record_audit(
        session,
        data_export.EXPORT_EVENT,
        actor_id=user.id,
        subject_id=user.id,
        request_id=request_id,
        metadata={"format": format},
    )
    await session.commit()
    data_exports.labels(format=format, outcome="delivered").inc()
    if format == "pdf":
        content = data_export.render_pdf(document, user.preferred_language)
        media_type, filename = "application/pdf", "iris-my-data.pdf"
    else:
        content = json.dumps(document, ensure_ascii=False, indent=2).encode()
        media_type, filename = "application/json", "iris-my-data.json"
    return Response(
        content=content,
        media_type=media_type,
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "Cache-Control": "no-store",
        },
    )


class DeletionInput(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    confirmation_phrase: Annotated[str, Field(alias="confirmationPhrase", max_length=64)]


@router.post(
    "/me/deletion",
    operation_id="deleteMyAccount",
    status_code=status.HTTP_202_ACCEPTED,
)
async def delete_my_account(
    body: DeletionInput, principal: CurrentPrincipal, session: Session
) -> Response:
    """Start deleting the account; the caller is signed out now and cannot sign in again."""
    user = await _active_user(principal, session)
    if {role.value for role in principal.roles} & account_deletion.PRIVILEGED_ROLES:
        raise CodedProblem(
            status.HTTP_409_CONFLICT,
            "privacy.deletion_role_conflict",
            "Owners and professors cannot delete their account here",
        )
    if not account_deletion.confirmation_phrase_matches(
        user.preferred_language, body.confirmation_phrase
    ):
        raise CodedProblem(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            "privacy.deletion_phrase_invalid",
            "The confirmation phrase does not match",
            field="confirmationPhrase",
        )
    await account_deletion.request_deletion(session, user)
    await session.commit()
    accepted = Response(status_code=status.HTTP_202_ACCEPTED)
    clear_session_cookie(accepted)
    return accepted
