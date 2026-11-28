"""Own profile routes (feature 011): read and versioned partial update of ``/me/profile``."""

from __future__ import annotations

import logging
import os
from datetime import date
from typing import Annotated, Any

from fastapi import APIRouter, Header, Request, Response
from iris_security.authorization import Action, ResourceScope, Role, denial_code, is_authorized
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.exc import IntegrityError

from identity.api.problems import CodedProblem
from identity.api.teacher_invitations import CurrentPrincipal, Session
from identity.auth.principal import configured_studio_id
from identity.auth.rate_limit import SlidingWindowLimiter
from identity.auth.request_source import source_of
from identity.domain import email_change, profile
from identity.domain.email_change import EmailChangeError
from identity.domain.profile import ProfileError

router = APIRouter(tags=["Identity and security"])
logger = logging.getLogger(__name__)
# Public confirmation: 10 attempts per minute per client address and process (research R5).
confirm_limiter = SlidingWindowLimiter(limit=10, window=60.0)
IfMatch = Annotated[str | None, Header(alias="If-Match")]


class AddressInput(BaseModel):
    """Postal address; completeness and lengths are checked in the domain for stable codes."""

    model_config = ConfigDict(extra="forbid")

    line1: str | None = None
    line2: str | None = None
    postcode: str | None = None
    city: str | None = None
    country: str | None = None


class ProfileUpdate(BaseModel):
    """Partial update; ``email`` and unknown fields are refused, ``null`` clears an optional."""

    model_config = ConfigDict(extra="forbid")

    givenName: str | None = None  # noqa: N815 - wire name
    familyName: str | None = None  # noqa: N815
    publicDisplayName: str | None = None  # noqa: N815
    phone: str | None = None
    address: AddressInput | None = None
    birthDate: date | None = None  # noqa: N815


def _authorize(principal: Any) -> None:
    scope = ResourceScope(studio_id=configured_studio_id(), owner_user_id=principal.user_id)
    if not is_authorized(principal, Action.MANAGE_OWN_PROFILE, scope):
        raise CodedProblem(
            403,
            denial_code(principal, Action.MANAGE_OWN_PROFILE, scope) or "profile.forbidden",
            "Access to this profile is not allowed",
        )


def _is_staff(principal: Any) -> bool:
    return bool(principal.roles & {Role.PROFESSOR, Role.OWNER})


@router.get("/me/profile", operation_id="getMyProfile")
async def get_my_profile(
    principal: CurrentPrincipal, session: Session, request: Request, response: Response
) -> dict[str, Any]:
    """The caller's own editable profile; ``ETag`` is the version PATCH needs."""
    _authorize(principal)
    user = await profile.load(session, principal.user_id)
    response.headers["ETag"] = profile.etag(user)
    return await profile.to_response(
        session,
        user,
        staff=_is_staff(principal),
        email_change_enabled=_email_change_enabled(request),
    )


@router.patch("/me/profile", operation_id="updateMyProfile")
async def update_my_profile(
    body: ProfileUpdate,
    principal: CurrentPrincipal,
    session: Session,
    request: Request,
    response: Response,
    if_match: IfMatch = None,
) -> dict[str, Any]:
    """Save the sent fields when ``If-Match`` holds the current version."""
    _authorize(principal)
    if if_match is None:
        raise CodedProblem(428, "profile.version_required", "If-Match is required")
    changes = body.model_dump(include=body.model_fields_set, mode="python")
    for key in ("givenName", "familyName"):
        if key in changes and changes[key] is None:
            raise CodedProblem(422, "profile.name_required", "A name is required", field=key)
    staff = _is_staff(principal)
    enabled = _email_change_enabled(request)
    if "publicDisplayName" in changes and not staff:
        raise CodedProblem(403, "profile.public_name_not_allowed", "The public name cannot be set")
    try:
        user = await profile.save_profile(
            session,
            principal.user_id,
            expected_version=profile.parse_etag(if_match),
            changes=changes,
            staff=staff,
            request_id=getattr(request.state, "request_id", None),
        )
    except ProfileError as error:
        await session.rollback()
        if error.status_code == 412:
            current = await profile.load(session, principal.user_id)
            raise CodedProblem(
                412,
                error.code,
                error.detail,
                headers={"ETag": profile.etag(current)},
                current=await profile.to_response(
                    session, current, staff=staff, email_change_enabled=enabled
                ),
            ) from None
        raise CodedProblem(error.status_code, error.code, error.detail, field=error.field) from None
    await session.commit()
    response.headers["ETag"] = profile.etag(user)
    return await profile.to_response(session, user, staff=staff, email_change_enabled=enabled)


def _email_change_enabled(request: Request) -> bool:
    return getattr(request.app.state, "keycloak_admin", None) is not None


class EmailChangeInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    newEmail: Annotated[str, Field(max_length=320)]  # noqa: N815 - wire name


class ConfirmationInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    token: Annotated[str, Field(max_length=512)]


def _problem(error: EmailChangeError) -> CodedProblem:
    return CodedProblem(error.status_code, error.code, error.detail, field=error.field)


def _unavailable() -> CodedProblem:
    return CodedProblem(
        503, "profile.email_change_unavailable", "Changing the email is unavailable"
    )


async def _send_account_email(
    request: Request, kind: str, to: str, language: str, link: str | None = None
) -> bool:
    """Ask Notifications to send; True only when it answered 202. Nothing sensitive is logged."""
    client = getattr(request.app.state, "notifications_client", None)
    if client is None:
        logger.warning("account_email_unavailable", extra={"kind": kind})
        return False
    payload: dict[str, str] = {"kind": kind, "to": to, "language": language}
    if link is not None:
        payload["link"] = link
    try:
        result = await client.post_json(
            "/internal/v1/account-emails",
            payload,
            operation="notifications.account_email.send",
            expected_statuses={200, 202, 502},
            request_id=getattr(request.state, "request_id", None),
        )
        outcome = result.status_code
    except Exception:  # Upstream detail stays out of the logs.
        outcome = None
    logger.info("account_email", extra={"kind": kind, "outcome": outcome})
    return outcome == 202


@router.post("/me/email-change", operation_id="requestEmailChange", status_code=202)
async def request_email_change(
    body: EmailChangeInput, principal: CurrentPrincipal, session: Session, request: Request
) -> Response:
    """Send a confirmation link to the new address; it replaces any earlier pending change."""
    user = await profile.load(session, principal.user_id)
    scope = ResourceScope(studio_id=configured_studio_id(), owner_user_id=principal.user_id)
    if not is_authorized(principal, Action.CHANGE_OWN_EMAIL, scope):
        raise CodedProblem(
            401,
            "auth.reauthentication_required",
            "A recent sign-in is required",
            headers={"WWW-Authenticate": "Bearer"},
        )
    base = os.environ.get("IRIS_WEB_BASE_URL", "").rstrip("/")
    if getattr(request.app.state, "keycloak_admin", None) is None or not base:
        raise _unavailable()
    try:
        token, new_email = await email_change.request_change(
            session,
            user,
            body.newEmail,
            request_id=getattr(request.state, "request_id", None),
        )
    except EmailChangeError as error:
        await session.rollback()
        raise _problem(error) from None
    except IntegrityError:  # A concurrent request took the address first.
        await session.rollback()
        raise _problem(email_change.address_unavailable()) from None
    link = f"{base}/account/email/confirm#token={token}"
    if not await _send_account_email(
        request, "email_change_confirmation", new_email, user.preferred_language, link
    ):
        await session.rollback()
        raise _unavailable()
    await session.commit()
    return Response(status_code=202)


@router.delete("/me/email-change", operation_id="cancelEmailChange", status_code=204)
async def cancel_email_change(
    principal: CurrentPrincipal, session: Session, request: Request
) -> Response:
    """Drop the pending change; idempotent."""
    _authorize(principal)
    await email_change.cancel_change(
        session, principal.user_id, request_id=getattr(request.state, "request_id", None)
    )
    await session.commit()
    return Response(status_code=204)


@router.post("/email-change/confirmation", operation_id="confirmEmailChange", status_code=204)
async def confirm_email_change(
    body: ConfirmationInput, session: Session, request: Request
) -> Response:
    """Public: apply the change named by the emailed token. Rate limited per client address."""
    wait = confirm_limiter.check(source_of(request))
    if wait is not None:
        raise CodedProblem(
            429,
            "profile.email_change_rate_limited",
            "Too many attempts, try again later",
            headers={"Retry-After": str(wait)},
        )
    try:
        confirmed = await email_change.confirm_change(
            session,
            body.token,
            getattr(request.app.state, "keycloak_admin", None),
            request_id=getattr(request.state, "request_id", None),
        )
    except EmailChangeError as error:
        await session.rollback()
        raise _problem(error) from None
    await session.commit()
    # The change is done; a missed notice is logged by the sender and does not undo it.
    await _send_account_email(
        request, "email_changed_notice", confirmed.old_email, confirmed.language
    )
    return Response(status_code=204)
