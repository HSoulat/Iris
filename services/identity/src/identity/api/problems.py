"""Problems with a stable ``code`` (and optional ``field``) for identity routes.

The client cannot rely on the English ``detail``, so these exceptions add ``code`` (for example
``privacy.export_rate_limited``) and, for validation, ``field`` to the shared problem body.

Codes are stable once released (never rename one); the client maps each to translated text.
Privacy routes (``me.py``): ``privacy.export_format_invalid`` (``field`` ``format``),
``privacy.export_rate_limited``, ``privacy.export_unavailable``,
``privacy.deletion_phrase_invalid`` (``field`` ``confirmationPhrase``), and
``privacy.deletion_role_conflict``. Agreement routes and domain: ``agreement.not_published``,
``agreement.draft_missing``, ``agreement.draft_stale``, ``agreement.texts_missing``, and
``agreement.not_latest``. Profile routes (``profile.py``, feature 011):
``profile.version_required`` (428), ``profile.version_conflict`` (412, body carries
``current``), ``profile.forbidden`` (403), ``profile.public_name_not_allowed`` (403), and the
422 validation codes ``profile.name_required``, ``profile.name_too_long``,
``profile.name_invalid``, ``profile.phone_invalid``, ``profile.address_incomplete``,
``profile.address_too_long``, ``profile.birth_date_future``, and
``profile.birth_date_under_minimum`` (each with ``field``).
``privacy.data_exported``, ``privacy.account_deleted``,
``agreement.accepted``, and ``agreement.published`` are audit event names, not problem codes.
"""

from typing import Any

from fastapi import HTTPException


class CodedProblem(HTTPException):
    """An HTTP problem whose body also carries ``code`` and optionally ``field``."""

    def __init__(
        self,
        status_code: int,
        code: str,
        detail: str,
        *,
        field: str | None = None,
        headers: dict[str, str] | None = None,
        current: dict[str, Any] | None = None,
    ) -> None:
        super().__init__(status_code=status_code, detail=detail, headers=headers)
        self.code = code
        self.field = field
        self.current = current

    def extra(self) -> dict[str, Any]:
        """The members added to the shared problem body."""
        members: dict[str, Any] = {"code": self.code}
        if self.field is not None:
            members["field"] = self.field
        if self.current is not None:
            members["current"] = self.current
        return members


# Request-validation failures that map to a code, by route path and offending location.
VALIDATION_CODES: dict[tuple[str, str, str], tuple[str, str]] = {
    ("/api/v1/me/data-export", "query", "format"): ("privacy.export_format_invalid", "format"),
    ("/api/v1/me/deletion", "body", "confirmationPhrase"): (
        "privacy.deletion_phrase_invalid",
        "confirmationPhrase",
    ),
}
