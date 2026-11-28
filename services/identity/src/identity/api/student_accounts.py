"""Current-user, browser-session, and authoritative authorization-status routes."""

from __future__ import annotations

import logging
import os
import secrets
from datetime import UTC, datetime
from typing import Annotated, Any, Literal
from uuid import UUID

import jwt
from fastapi import APIRouter, Depends, Header, HTTPException, Request, Response, status
from iris_security.authorization import Principal
from iris_security.http import require_service
from iris_security.principal import CSRF_HEADER_NAME, STATUS_OPERATION, agreement_exempt
from jwt.exceptions import PyJWKClientError
from pydantic import BaseModel, ConfigDict, Field, model_validator
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool

from identity.auth.csrf import csrf_token_digest, validate_csrf_token
from identity.auth.principal import require_principal
from identity.auth.web_sessions import (
    SESSION_COOKIE_NAME,
    clear_session_cookie,
    credential_digest,
    is_session_active,
    revoke_session,
)
from identity.db import get_session
from identity.domain.profile import address_of
from identity.domain.security_audit import record_audit
from identity.domain.student_accounts import (
    AccountDisabled,
    EmailInUse,
    active_roles,
    bearer_status,
    cookie_status,
    upsert_student,
)
from identity.models.accounts import ApplicationSession, User
from identity.observability import provider_sign_out_failures

logger = logging.getLogger(__name__)
router = APIRouter()
# Internal operations are served at the service root, outside the public /api/v1 tree.
internal_router = APIRouter()


def studio_id() -> UUID:
    """Return the configured single-studio scope or fail closed."""
    value = os.environ.get("IRIS_STUDIO_ID")
    if not value:
        raise HTTPException(status_code=503, detail="Studio scope is not configured")
    return UUID(value)


class AuthorizationStatusRequest(BaseModel):
    """Either verified bearer facts or browser-session digests, never raw credentials."""

    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    studio_id: Annotated[UUID, Field(alias="studioId")]
    identity_subject: Annotated[str | None, Field(alias="identitySubject", max_length=255)] = None
    session_id: Annotated[str | None, Field(alias="sessionId", max_length=255)] = None
    session_credential_digest: Annotated[
        str | None, Field(alias="sessionCredentialDigest", pattern=r"^[0-9a-f]{64}$")
    ] = None
    csrf_token_digest: Annotated[
        str | None, Field(alias="csrfTokenDigest", pattern=r"^[0-9a-f]{64}$")
    ] = None
    require_csrf: Annotated[bool, Field(alias="requireCsrf")] = False

    @model_validator(mode="after")
    def one_credential_kind(self) -> AuthorizationStatusRequest:
        if (self.identity_subject is None) == (self.session_credential_digest is None):
            raise ValueError("Provide exactly one of identitySubject or sessionCredentialDigest")
        return self


@internal_router.post(
    "/internal/v1/authorization/status",
    operation_id="checkCurrentAuthorizationStatus",
    tags=["Internal services"],
    dependencies=[
        Depends(require_service("studio", "commerce", "notifications", operation=STATUS_OPERATION))
    ],
)
async def check_authorization_status(
    body: AuthorizationStatusRequest,
    session: Annotated[AsyncSession, Depends(get_session)],
) -> dict[str, object]:
    """Return current account, session, and role state; inactive is a 200 with active=false."""
    if body.studio_id != studio_id():
        return {
            "active": False,
            "userId": None,
            "roles": [],
            "mfaAuthenticatedAt": None,
            "agreementAcceptanceRequired": False,
        }
    if body.identity_subject is not None:
        result = await bearer_status(
            session,
            identity_subject=body.identity_subject,
            provider_session_id=body.session_id,
            studio_id=body.studio_id,
        )
    else:
        result = await cookie_status(
            session,
            credential_digest=body.session_credential_digest or "",
            csrf_token_digest=body.csrf_token_digest,
            require_csrf=body.require_csrf,
            studio_id=body.studio_id,
        )
    await session.commit()
    return result.as_response()


@router.get("/me", operation_id="getCurrentUser", tags=["Identity and security"])
@agreement_exempt
async def get_current_user(
    request: Request,
    session: Annotated[AsyncSession, Depends(get_session)],
    authorization: Annotated[str | None, Header()] = None,
) -> dict[str, Any]:
    """Return the caller's profile; first bearer sign-in provisions the student profile."""
    scope = studio_id()
    app_session: ApplicationSession | None = None
    if authorization is not None:
        claims = await _verified_claims(request, authorization)
        try:
            user = await upsert_student(
                session,
                identity_subject=str(claims["sub"]),
                email=str(claims.get("email") or ""),
                display_name=str(claims.get("name") or claims.get("preferred_username") or ""),
                studio_id=scope,
                given_name=str(claims.get("given_name") or ""),
                family_name=str(claims.get("family_name") or ""),
                token_issued_at=_issued_at(claims),
            )
        except AccountDisabled:
            raise _unauthorized() from None
        except EmailInUse:
            raise HTTPException(
                status_code=409, detail="Email is linked to another account"
            ) from None
        except ValueError:
            raise HTTPException(
                status_code=422, detail="Verified email claim is required"
            ) from None
        provider_session = claims.get("sid") if isinstance(claims.get("sid"), str) else None
        result = await bearer_status(
            session,
            identity_subject=user.identity_subject,
            provider_session_id=provider_session,
            studio_id=scope,
        )
    else:
        app_session = await _cookie_session(request, session)
        user = await session.get(User, app_session.user_id)
        if user is None or user.status != "active":
            raise _unauthorized()
        result = await cookie_status(
            session,
            credential_digest=app_session.credential_digest or "",
            csrf_token_digest=None,
            require_csrf=False,
            studio_id=scope,
        )
    await session.commit()
    if not result.active:
        raise _unauthorized()
    return current_user_response(
        user,
        list(await active_roles(session, user.id, scope)),
        app_session,
        agreement_acceptance_required=result.agreement_acceptance_required,
    )


def current_user_response(
    user: User,
    roles: list[str],
    app_session: ApplicationSession | None = None,
    *,
    agreement_acceptance_required: bool = False,
) -> dict[str, Any]:
    """The `/me` body: profile, active roles, the saved interface language (FR-048), and
    whether the student owes the latest end-user agreement (FR-063)."""
    return {
        "id": str(user.id),
        "email": user.email,
        "displayName": user.display_name,
        "roles": roles,
        "preferredLanguage": user.preferred_language,
        "agreementAcceptanceRequired": agreement_acceptance_required,
    }


def _iso(value: datetime | None) -> str | None:
    if value is None:
        return None
    aware = value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)
    return aware.isoformat().replace("+00:00", "Z")


class PreferencesInput(BaseModel):
    """Account preferences the client may change; at least one field is required."""

    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    preferred_language: Annotated[Literal["fr", "en"] | None, Field(alias="preferredLanguage")] = (
        None
    )

    @model_validator(mode="after")
    def not_empty(self) -> PreferencesInput:
        if self.preferred_language is None:
            raise ValueError("At least one preference is required")
        return self


@router.patch(
    "/me/preferences",
    operation_id="updateMyPreferences",
    status_code=status.HTTP_204_NO_CONTENT,
    tags=["Identity and security"],
)
async def update_my_preferences(
    body: PreferencesInput,
    principal: Annotated[Principal, Depends(require_principal)],
    session: Annotated[AsyncSession, Depends(get_session)],
) -> Response:
    """Save the caller's interface language, used for emails and notifications (FR-048)."""
    user = await session.get(User, principal.user_id)
    if user is None or user.status != "active":
        raise _unauthorized()
    if body.preferred_language is not None:
        user.preferred_language = body.preferred_language
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/auth/csrf", operation_id="getCsrfToken", tags=["Identity and security"])
@agreement_exempt
async def get_csrf_token(
    request: Request,
    session: Annotated[AsyncSession, Depends(get_session)],
) -> dict[str, str]:
    """Rotate and return the CSRF token bound to the current browser session."""
    app_session = await _cookie_session(request, session)
    token = secrets.token_urlsafe(32)
    app_session.csrf_secret_digest = csrf_token_digest(token)
    await session.commit()
    return {"csrfToken": token}


@router.delete(
    "/auth/web-session",
    operation_id="endWebSession",
    status_code=status.HTTP_204_NO_CONTENT,
    tags=["Identity and security"],
)
@agreement_exempt
async def end_web_session(
    request: Request,
    session: Annotated[AsyncSession, Depends(get_session)],
) -> Response:
    """Revoke the browser session after CSRF validation and clear its cookie."""
    app_session = await _cookie_session(request, session)
    if not validate_csrf_token(
        app_session.csrf_secret_digest, request.headers.get(CSRF_HEADER_NAME)
    ):
        raise HTTPException(status_code=403, detail="CSRF validation failed")
    revoke_session(app_session)
    provider_ended = await _end_provider_session(request, app_session)
    await record_audit(
        session,
        "auth.web_sign_out",
        actor_id=app_session.user_id,
        subject_id=app_session.user_id,
        request_id=getattr(request.state, "request_id", None),
        metadata={"providerSessionEnded": provider_ended},
    )
    await session.commit()
    response = Response(status_code=status.HTTP_204_NO_CONTENT)
    clear_session_cookie(response)
    return response


async def _end_provider_session(request: Request, app_session: ApplicationSession) -> bool:
    """End the Keycloak session best-effort (feature 014 R7); failures are logged and counted."""
    sid = app_session.provider_session_id
    if not sid:
        return False
    admin = getattr(request.app.state, "keycloak_admin", None)
    ended = await admin.end_user_session(sid) if admin is not None else False
    if not ended:
        provider_sign_out_failures.inc()
        logger.warning("auth.web_sign_out.provider_session_not_ended")
    return ended


def _issued_at(claims: dict[str, object]) -> datetime | None:
    """The token's ``iat`` (epoch seconds), or None if absent or invalid."""
    value = claims.get("iat")
    if isinstance(value, bool) or not isinstance(value, int | float):
        return None
    try:
        return datetime.fromtimestamp(value, UTC)
    except (OverflowError, OSError, ValueError):
        return None


async def _verified_claims(request: Request, authorization: str) -> dict[str, object]:
    scheme, separator, token = authorization.partition(" ")
    if scheme.lower() != "bearer" or not separator or not token.strip():
        raise _unauthorized()
    verifier = getattr(request.app.state, "oidc_verifier", None)
    if verifier is None:
        raise HTTPException(status_code=503, detail="Sign-in is not configured")
    try:
        return await run_in_threadpool(verifier.verify_access_token, token.strip())
    except jwt.InvalidTokenError:
        raise _unauthorized() from None
    except PyJWKClientError:
        raise HTTPException(status_code=503, detail="Signing keys are unavailable") from None


async def _cookie_session(request: Request, session: AsyncSession) -> ApplicationSession:
    cookie = request.cookies.get(SESSION_COOKIE_NAME)
    if not cookie:
        raise _unauthorized()
    app_session = await session.scalar(
        select(ApplicationSession).where(
            ApplicationSession.credential_digest == credential_digest(cookie),
            ApplicationSession.session_type == "web",
        )
    )
    if app_session is None or not is_session_active(app_session, privileged=False):
        raise _unauthorized()
    return app_session


def _unauthorized() -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Authentication is required",
        headers={"WWW-Authenticate": "Bearer"},
    )


class ProfileLookup(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    user_ids: Annotated[list[UUID], Field(alias="userIds", min_length=1, max_length=500)]


@internal_router.post(
    "/internal/v1/users/profiles",
    operation_id="lookupRosterProfiles",
    tags=["Internal services"],
    dependencies=[
        Depends(
            require_service(
                "studio", "notifications", "commerce", operation="identity.profiles.read"
            )
        )
    ],
)
async def lookup_roster_profiles(
    body: ProfileLookup, session: Annotated[AsyncSession, Depends(get_session)]
) -> dict[str, list[dict[str, str | bool]]]:
    """Return name, email, and saved language for rosters, notifications, and reports.

    Studio enforces who may see a roster; commerce uses names only in owner-only reports.
    """
    users = await session.scalars(select(User).where(User.id.in_(body.user_ids)))
    return {
        "items": [
            {
                "id": str(user.id),
                "displayName": user.display_name,
                "email": user.email,
                "preferredLanguage": user.preferred_language,
            }
            for user in users
        ]
    }


class ContactLookup(BaseModel):
    model_config = ConfigDict(extra="forbid")

    ids: Annotated[list[UUID], Field(min_length=1, max_length=50)]


@internal_router.post(
    "/internal/v1/users/contacts",
    operation_id="lookupUserContacts",
    tags=["Internal services"],
    dependencies=[Depends(require_service("studio", operation="identity.contacts.read"))],
)
async def lookup_user_contacts(
    body: ContactLookup, session: Annotated[AsyncSession, Depends(get_session)]
) -> dict[str, list[dict[str, Any]]]:
    """Return phone, address, and birth date for the studio's roster contact view.

    Studio checks the roster relation first; no other workload may read these fields.
    Unknown ids are omitted.
    """
    users = await session.scalars(select(User).where(User.id.in_(body.ids)))
    return {
        "items": [
            {
                "id": str(user.id),
                "phone": user.phone,
                "address": address_of(user),
                "birthDate": user.birth_date.isoformat() if user.birth_date else None,
            }
            for user in users
        ]
    }
