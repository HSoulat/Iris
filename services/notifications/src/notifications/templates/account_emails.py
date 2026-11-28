"""Account emails for the email-change flow (spec 011, US2).

The confirmation link carries a single-use secret, so it is rendered and handed to the email
provider immediately and never stored or logged.
"""

from __future__ import annotations

from types import ModuleType

from notifications.providers.channels import EmailMessage
from notifications.templates.en import email_change_confirmation as confirmation_en
from notifications.templates.en import email_changed_notice as notice_en
from notifications.templates.fr import email_change_confirmation as confirmation_fr
from notifications.templates.fr import email_changed_notice as notice_fr

_CONFIRMATION: dict[str, ModuleType] = {"fr": confirmation_fr, "en": confirmation_en}
_NOTICE: dict[str, ModuleType] = {"fr": notice_fr, "en": notice_en}


def render_confirmation(to: str, link: str, language: str = "fr") -> EmailMessage:
    text = _CONFIRMATION.get(language, confirmation_fr)
    return EmailMessage(to=to, subject=text.SUBJECT, text=text.body(link))


def render_notice(to: str, language: str = "fr") -> EmailMessage:
    text = _NOTICE.get(language, notice_fr)
    return EmailMessage(to=to, subject=text.SUBJECT, text=text.body())
