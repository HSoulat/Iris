"""Owner-issued professor invitation email (FR-009, US3/AC2).

The accept link carries the single-use invitation token, so it is rendered and handed to
the email provider immediately and never stored in a delivery record, outbox, or log.
"""

from __future__ import annotations

from types import ModuleType

from notifications.providers.channels import EmailMessage
from notifications.templates.en import teacher_invitation_email as english
from notifications.templates.fr import teacher_invitation_email as french

_LANGUAGES: dict[str, ModuleType] = {"fr": french, "en": english}


def render(to: str, accept_url: str, expires_at: str, language: str = "fr") -> EmailMessage:
    text = _LANGUAGES.get(language, french)
    return EmailMessage(to=to, subject=text.SUBJECT, text=text.body(accept_url, expires_at))
