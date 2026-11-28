"""Own-profile rules (feature 011, research R9): validation and the version-checked save.

Values are never logged or audited here; the audit entry names the changed fields only.
"""

from __future__ import annotations

import re
import unicodedata
from datetime import UTC, date, datetime
from typing import Any
from uuid import UUID
from zoneinfo import ZoneInfo

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from identity.domain.security_audit import record_audit
from identity.models.accounts import EmailChange, User

PARIS = ZoneInfo("Europe/Paris")
MINIMUM_AGE = 16
_PHONE = re.compile(r"^\+?[0-9 ().-]{6,24}$")
_NAME_PUNCTUATION = frozenset(" '’-.")
# Address field -> (required, maximum length).
_ADDRESS_RULES = {
    "line1": (True, 120),
    "line2": (False, 120),
    "postcode": (True, 20),
    "city": (True, 80),
    "country": (True, 60),
}


class ProfileError(Exception):
    """A stable-coded failure; ``status_code`` is the HTTP status the route reports."""

    def __init__(self, status_code: int, code: str, detail: str, field: str | None = None) -> None:
        super().__init__(code)
        self.status_code = status_code
        self.code = code
        self.detail = detail
        self.field = field


def _invalid(code: str, field: str, detail: str) -> ProfileError:
    return ProfileError(422, code, detail, field)


def today_paris() -> date:
    """Today's date in the studio's time zone; tests patch this for a fixed clock."""
    return datetime.now(UTC).astimezone(PARIS).date()


def validate_name(value: str, field: str) -> str:
    name = value.strip()
    if not name:
        raise _invalid("profile.name_required", field, "A name is required")
    if len(name) > 80:
        raise _invalid("profile.name_too_long", field, "A name holds at most 80 characters")
    for char in name:
        if char not in _NAME_PUNCTUATION and unicodedata.category(char)[0] not in {"L", "M"}:
            raise _invalid("profile.name_invalid", field, "A name holds letters only")
    return name


def validate_public_name(value: str) -> str:
    name = value.strip()
    if not name or any(unicodedata.category(char) == "Cc" for char in name):
        raise _invalid("profile.public_name_invalid", "publicDisplayName", "A name is required")
    if len(name) > 60:
        raise _invalid(
            "profile.public_name_too_long",
            "publicDisplayName",
            "The public name holds at most 60 characters",
        )
    return name


def validate_phone(value: str) -> str:
    phone = value.strip()
    digits = sum(char.isdigit() for char in phone)
    if not _PHONE.match(phone) or not 6 <= digits <= 15:
        raise _invalid("profile.phone_invalid", "phone", "The phone number is not valid")
    return phone


def validate_address(value: dict[str, str | None]) -> dict[str, str | None]:
    cleaned: dict[str, str | None] = {}
    for key, (required, _) in _ADDRESS_RULES.items():
        text = (value.get(key) or "").strip()
        if required and not text:
            raise _invalid("profile.address_incomplete", "address", "The address is incomplete")
        cleaned[key] = text or None
    for key, (_, limit) in _ADDRESS_RULES.items():
        if len(cleaned[key] or "") > limit:
            raise _invalid("profile.address_too_long", "address", "An address line is too long")
    return cleaned


def validate_birth_date(value: date) -> date:
    today = today_paris()
    if value > today:
        raise _invalid("profile.birth_date_future", "birthDate", "The birth date is in the future")
    age = today.year - value.year - ((today.month, today.day) < (value.month, value.day))
    if age < MINIMUM_AGE:
        raise _invalid(
            "profile.birth_date_under_minimum", "birthDate", "The minimum age is 16 years"
        )
    return value


def parse_etag(header: str) -> int | None:
    """The version in an ``If-Match`` value such as ``"3"``; ``None`` when it is not one."""
    text = header.strip().removeprefix("W/").strip('"')
    return int(text) if text.isdigit() else None


def etag(user: User) -> str:
    return f'"{user.profile_version}"'


def address_of(user: User) -> dict[str, str | None] | None:
    """The postal address as the ``PostalAddress`` shape, or ``None`` when none is saved."""
    if user.address_line1 is None:
        return None
    return {
        "line1": user.address_line1,
        "line2": user.address_line2,
        "postcode": user.address_postcode,
        "city": user.address_city,
        "country": user.address_country,
    }


async def to_response(
    session: AsyncSession, user: User, *, staff: bool, email_change_enabled: bool = True
) -> dict[str, Any]:
    """The ``MyProfile`` body; the public display name is shown to staff only.

    ``email_change_enabled`` is false when the Keycloak admin adapter is unconfigured.
    """
    pending = (
        await session.execute(select(EmailChange).where(EmailChange.user_id == user.id))
    ).scalar_one_or_none()
    pending_body = None
    if pending is not None and _aware(pending.expires_at) > datetime.now(UTC):
        pending_body = {
            "newEmail": pending.new_email,
            "expiresAt": _aware(pending.expires_at).isoformat(),
        }
    body: dict[str, Any] = {
        "email": user.email,
        "givenName": user.given_name,
        "familyName": user.family_name,
        "publicDisplayNameAllowed": staff,
        "phone": user.phone,
        "address": address_of(user),
        "birthDate": user.birth_date.isoformat() if user.birth_date else None,
        "pendingEmailChange": pending_body,
        "emailChangeAllowed": email_change_enabled,
    }
    if staff:
        body["publicDisplayName"] = user.public_display_name
    return body


def _aware(value: datetime) -> datetime:
    return value if value.tzinfo else value.replace(tzinfo=UTC)


async def load(session: AsyncSession, user_id: UUID | None) -> User:
    user = await session.get(User, user_id) if user_id else None
    if user is None:
        raise ProfileError(404, "profile.not_found", "Profile not found")
    return user


async def save_profile(
    session: AsyncSession,
    user_id: UUID,
    *,
    expected_version: int | None,
    changes: dict[str, Any],
    request_id: str | None,
    staff: bool = False,
) -> User:
    """Validate ``changes`` (camelCase keys, only those sent) and save them if the version holds.

    Raises ``ProfileError`` for a stale version (412) or an invalid value (422). The caller
    commits on success and rolls back on error.
    """
    if "publicDisplayName" in changes and not staff:
        raise ProfileError(403, "profile.public_name_not_allowed", "The public name cannot be set")
    user = await load(session, user_id)
    if expected_version is None or expected_version != user.profile_version:
        raise ProfileError(412, "profile.version_conflict", "The profile changed since it was read")

    values: dict[str, Any] = {}
    given = user.given_name
    family = user.family_name
    if "givenName" in changes:
        given = values["given_name"] = validate_name(changes["givenName"], "givenName")
    if "familyName" in changes:
        family = values["family_name"] = validate_name(changes["familyName"], "familyName")
    if "publicDisplayName" in changes:
        raw_public = changes["publicDisplayName"]
        values["public_display_name"] = (
            None if raw_public is None else validate_public_name(raw_public)
        )
    if "phone" in changes:
        values["phone"] = None if changes["phone"] is None else validate_phone(changes["phone"])
    if "address" in changes:
        raw = changes["address"]
        cleaned = dict.fromkeys(_ADDRESS_RULES) if raw is None else validate_address(raw)
        for key, value in cleaned.items():
            values[f"address_{key}"] = value
    if "birthDate" in changes:
        raw_date = changes["birthDate"]
        values["birth_date"] = None if raw_date is None else validate_birth_date(raw_date)
    if "givenName" in changes or "familyName" in changes:
        values["display_name"] = f"{given} {family}".strip()

    # The conditional update closes the race between the read above and this write.
    result = await session.execute(
        update(User)
        .where(User.id == user_id, User.profile_version == expected_version)
        .values(**values, profile_version=expected_version + 1)
    )
    if result.rowcount == 0:
        raise ProfileError(412, "profile.version_conflict", "The profile changed since it was read")
    await session.refresh(user)
    await record_audit(
        session,
        "profile.changed",
        actor_id=user_id,
        subject_id=user_id,
        request_id=request_id,
        # Names only, never values; joined because audit metadata keeps scalars.
        metadata={"fields": ",".join(sorted(changes))},
    )
    return user
