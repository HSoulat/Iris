"""Internal operation that emails a professor invitation link on Identity's behalf.

Identity calls this right after issuing an invitation. The link holds a secret token, so
the email is sent synchronously and nothing about it is persisted; when no email provider
is configured, or the provider fails, the response says so and Identity falls back to
showing the owner a link to share privately.
"""

from __future__ import annotations

import logging
from datetime import datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Header, Request
from pydantic import BaseModel, ConfigDict, Field, field_validator

from notifications.api.internal_events import verify_internal_call
from notifications.templates import teacher_invitation_email

router = APIRouter()
logger = logging.getLogger(__name__)
INVITATION_EMAIL_OPERATION = "notifications.invitation_email.send"


class InvitationEmail(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    email: Annotated[str, Field(min_length=3, max_length=320, pattern=r"^[^@\s]+@[^@\s]+$")]
    accept_url: Annotated[str, Field(alias="acceptUrl", min_length=16, max_length=2048)]
    expires_at: Annotated[datetime, Field(alias="expiresAt")]
    language: Literal["fr", "en"] = "fr"

    @field_validator("accept_url")
    @classmethod
    def require_https(cls, value: str) -> str:
        if not value.startswith(("https://", "http://localhost")):
            raise ValueError("acceptUrl must be an HTTPS link")
        return value


async def require_identity(
    request: Request, authorization: Annotated[str | None, Header()] = None
) -> None:
    """Only Identity may ask for invitation emails."""
    await verify_internal_call(
        request, authorization, sources=("identity",), operation=INVITATION_EMAIL_OPERATION
    )


@router.post(
    "/internal/v1/invitation-emails",
    tags=["Internal services"],
    dependencies=[Depends(require_identity)],
)
async def send_invitation_email(
    body: InvitationEmail, request: Request
) -> dict[str, Literal["sent", "not_configured", "failed"]]:
    """Send now and report the outcome; never retried, so the token is not kept anywhere."""
    sender = getattr(request.app.state, "email_sender", None)
    if sender is None:
        return {"status": "not_configured"}
    message = teacher_invitation_email.render(
        body.email,
        body.accept_url,
        body.expires_at.date().isoformat(),
        body.language,
    )
    try:
        await sender.send(message)
    except Exception:  # Provider/transport failure: the owner shares the link instead.
        logger.warning("invitation_email_failed")
        return {"status": "failed"}
    return {"status": "sent"}
