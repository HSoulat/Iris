"""End-user agreement routes (FR-063): public current text, owner draft and publish, acceptance.

`GET /agreement/current` and `POST /me/agreement-acceptances` are two of the five operations
that stay reachable while a student owes the agreement (research §24).
"""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Header, Request, Response, status
from iris_security.authorization import Action
from iris_security.principal import agreement_exempt
from pydantic import BaseModel, ConfigDict, Field

from identity.api.problems import CodedProblem
from identity.api.teacher_invitations import CurrentPrincipal, Session, require_owner_action
from identity.domain import agreement
from identity.domain.agreement import AgreementError, DraftTexts
from identity.domain.security_audit import record_audit

router = APIRouter(tags=["Identity and security"])
IfMatch = Annotated[str, Header(alias="If-Match")]
_MAX_TEXT = 200_000


class LocalizedText(BaseModel):
    model_config = ConfigDict(extra="forbid")

    fr: Annotated[str, Field(max_length=_MAX_TEXT)]
    en: Annotated[str | None, Field(max_length=_MAX_TEXT)] = None


class DraftInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    terms: LocalizedText | None = None
    privacy: LocalizedText | None = None


class AcceptanceInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    version: int


def _problem(error: AgreementError) -> CodedProblem:
    return CodedProblem(error.status_code, error.code, error.detail)


@router.get("/agreement/current", operation_id="getCurrentAgreement")
@agreement_exempt
async def get_current_agreement(session: Session) -> dict[str, object]:
    """The latest published agreement; public so it can be read before signing in."""
    latest = await agreement.latest_published(session)
    if latest is None:
        raise CodedProblem(404, "agreement.not_published", "No agreement has been published")
    return agreement.to_response(latest)


@router.post(
    "/me/agreement-acceptances",
    operation_id="acceptAgreement",
    status_code=status.HTTP_204_NO_CONTENT,
)
@agreement_exempt
async def accept_agreement(
    body: AcceptanceInput, principal: CurrentPrincipal, session: Session, request: Request
) -> Response:
    """Record the caller's acceptance; only the latest published version can be accepted."""
    assert principal.user_id is not None
    try:
        recorded = await agreement.accept(session, principal.user_id, body.version)
    except AgreementError as error:
        raise _problem(error) from None
    if recorded:
        await record_audit(
            session,
            "agreement.accepted",
            actor_id=principal.user_id,
            subject_id=principal.user_id,
            request_id=getattr(request.state, "request_id", None),
            metadata={"version": body.version, "method": "person"},
        )
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/admin/agreement/draft", operation_id="getAgreementDraft")
async def get_agreement_draft(
    principal: CurrentPrincipal, session: Session, response: Response
) -> dict[str, object]:
    """Owner-only draft, created from the latest published version when absent."""
    require_owner_action(principal, Action.MANAGE_STUDIO)
    draft = await agreement.get_or_create_draft(session)
    await session.commit()
    response.headers["ETag"] = agreement.etag(draft)
    return agreement.to_response(draft)


@router.put("/admin/agreement/draft", operation_id="saveAgreementDraft")
async def save_agreement_draft(
    body: DraftInput,
    principal: CurrentPrincipal,
    session: Session,
    response: Response,
    if_match: IfMatch,
) -> dict[str, object]:
    """Owner-only save of the draft's texts; ``If-Match`` carries the ETag last read."""
    require_owner_action(principal, Action.MANAGE_STUDIO)
    texts = DraftTexts(
        terms_fr=body.terms.fr if body.terms else None,
        terms_en=(body.terms.en or "") if body.terms else None,
        privacy_fr=body.privacy.fr if body.privacy else None,
        privacy_en=(body.privacy.en or "") if body.privacy else None,
    )
    try:
        draft = await agreement.save_draft(session, texts, if_match=if_match)
    except AgreementError as error:
        await session.rollback()
        raise _problem(error) from None
    await session.commit()
    response.headers["ETag"] = agreement.etag(draft)
    return agreement.to_response(draft)


@router.post("/admin/agreement/publish", operation_id="publishAgreement")
async def publish_agreement(
    principal: CurrentPrincipal, session: Session, request: Request
) -> dict[str, object]:
    """Owner-only: publish the draft as a new immutable version; students re-accept."""
    require_owner_action(principal, Action.MANAGE_STUDIO)
    assert principal.user_id is not None
    try:
        published = await agreement.publish(session, published_by=principal.user_id)
    except AgreementError as error:
        await session.rollback()
        raise _problem(error) from None
    await record_audit(
        session,
        "agreement.published",
        actor_id=principal.user_id,
        request_id=getattr(request.state, "request_id", None),
        metadata={"version": published.version},
    )
    await session.commit()
    return agreement.to_response(published)
