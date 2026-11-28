"""Refund confirmation email stating the amount refunded (FR-066).

The text comes from ``templates/fr`` or ``templates/en`` in the recipient's saved language;
French is the default. The amount is formatted with Babel from the minor-unit amount and
currency. The email carries no date, so no studio time zone applies.
"""

from __future__ import annotations

from types import ModuleType

from babel.numbers import format_currency, get_currency_precision

from notifications.providers.channels import EmailMessage
from notifications.templates.en import refund_issued_email as english
from notifications.templates.fr import refund_issued_email as french

TEMPLATE_KEY = "refund_issued"
_LANGUAGES: dict[str, ModuleType] = {"fr": french, "en": english}


def format_amount(amount_minor: int, currency: str, language: str) -> str:
    """Format a minor-unit amount in the recipient's locale (for example ``12,00 €``)."""
    digits = get_currency_precision(currency)
    return format_currency(
        amount_minor / 10**digits,
        currency,
        locale="en" if language == "en" else "fr",
    )


def render(amount_minor: int, currency: str, to: str, language: str = "fr") -> EmailMessage:
    text = _LANGUAGES.get(language, french)
    amount = format_amount(amount_minor, currency, language)
    return EmailMessage(to=to, subject=text.SUBJECT, text=text.body(amount))
