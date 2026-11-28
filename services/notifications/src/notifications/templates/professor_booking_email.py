"""Mandatory professor booking/cancellation email: no student identity or payment data.

The text comes from ``templates/fr`` or ``templates/en`` in the recipient's saved language
(FR-046, FR-048); French is the default.
"""

from __future__ import annotations

import os
from types import ModuleType

from notifications.providers.channels import EmailMessage
from notifications.templates.en import professor_booking_email as english
from notifications.templates.fr import professor_booking_email as french

TEMPLATE_KEY = "professor_booking_change"
_LANGUAGES: dict[str, ModuleType] = {"fr": french, "en": english}


def render(event_type: str, class_id: str, to: str, language: str = "fr") -> EmailMessage:
    """Point the professor to the authenticated roster instead of listing attendees."""
    text = _LANGUAGES.get(language, french)
    base = os.environ.get("IRIS_WEB_BASE_URL", "").rstrip("/")
    link = f"{base}/admin/rosters/{class_id}" if base else text.MISSING_LINK
    return EmailMessage(
        to=to,
        subject=text.SUBJECTS.get(event_type, text.DEFAULT_SUBJECT),
        text=text.body(link),
    )
