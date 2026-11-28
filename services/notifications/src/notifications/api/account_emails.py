"""Internal operation that sends account emails for the email-change flow on Identity's behalf.

`email_change_confirmation` goes to the new address with a single-use link;
`email_changed_notice` goes to the previous address. Like invitation emails, they are sent
synchronously and nothing is persisted. Logs hold the kind and the outcome only, never the
address or the link. Without an email provider the response is 200 `not_configured` (as for
invitation emails); a provider failure is a 502.
"""

from __future__ import annotations

import logging
from typing import Annotated, Literal, Self

from fastapi import APIRouter, Depends, Header, Request, Response
from pydantic import BaseModel, ConfigDict, Field, model_validator

from notifications.api.internal_events import verify_internal_call
from notifications.templates import account_emails

router = APIRouter()
logger = logging.getLogger(__name__)
ACCOUNT_EMAIL_OPERATION = "notifications.account_email.send"


class AccountEmail(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["email_change_confirmation", "email_changed_notice"]
    email: Annotated[str, Field(min_length=3, max_length=320, pattern=r"^[^@\s]+@[^@\s]+$")]
    link: Annotated[str | None, Field(min_length=16, max_length=2048)] = None
    language: Literal["fr", "en"] = "fr"

    @model_validator(mode="after")
    def check_link(self) -> Self:
        if self.kind == "email_change_confirmation":
            if self.link is None or not self.link.startswith(("https://", "http://localhost")):
                raise ValueError("link must be an HTTPS link")
        elif self.link is not None:
            raise ValueError("link is only used by email_change_confirmation")
        return self


async def require_identity(
    request: Request, authorization: Annotated[str | None, Header()] = None
) -> None:
    """Only Identity may ask for account emails."""
    await verify_internal_call(
        request, authorization, sources=("identity",), operation=ACCOUNT_EMAIL_OPERATION
    )


@router.post(
    "/internal/v1/account-emails",
    tags=["Internal services"],
    dependencies=[Depends(require_identity)],
    status_code=202,
)
async def send_account_email(
    body: AccountEmail, request: Request, response: Response
) -> dict[str, Literal["sent", "not_configured", "failed"]]:
    """Send now and report the outcome; never retried, so the link is not kept anywhere."""
    sender = getattr(request.app.state, "email_sender", None)
    if sender is None:
        logger.info("account_email_not_configured kind=%s", body.kind)
        response.status_code = 200
        return {"status": "not_configured"}
    if body.kind == "email_change_confirmation":
        assert body.link is not None
        message = account_emails.render_confirmation(body.email, body.link, body.language)
    else:
        message = account_emails.render_notice(body.email, body.language)
    try:
        await sender.send(message)
    except Exception:  # Provider/transport failure; the caller decides what to tell the user.
        logger.warning("account_email_failed kind=%s", body.kind)
        response.status_code = 502
        return {"status": "failed"}
    logger.info("account_email_sent kind=%s", body.kind)
    return {"status": "sent"}
