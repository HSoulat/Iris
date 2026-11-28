"""Personal data export (FR-059, research §15).

Identity adds the profile, preferences, and agreement acceptances it owns to the slices that
studio, commerce, and notifications return for one student. The document is built on request,
streamed, and never stored; only the audit event and the rate-limit count remain.
"""

from __future__ import annotations

import io
from collections.abc import Mapping
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID
from xml.sax.saxutils import escape

from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import getSampleStyleSheet
from reportlab.lib.units import cm
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from identity.domain.profile import _aware, address_of
from identity.models.accounts import EmailChange, SecurityAuditEvent, User
from identity.models.agreement import AgreementAcceptance

SCHEMA_VERSION = 1
EXPORT_EVENT = "privacy.data_exported"
LIMIT = 5
WINDOW = timedelta(hours=1)
SLICE_SERVICES = ("studio", "commerce", "notifications")
_MAX_CELL = 300


class SliceUnavailable(Exception):
    """A service could not provide its slice; the export fails as a whole (503)."""


def _iso(value: datetime | None) -> str | None:
    if value is None:
        return None
    aware = value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)
    return aware.isoformat().replace("+00:00", "Z")


async def recent_export_count(
    session: AsyncSession, user_id: UUID, now: datetime | None = None
) -> int:
    """Exports this student made within the rate window, counted from the audit trail."""
    since = (now or datetime.now(UTC)) - WINDOW
    return int(
        await session.scalar(
            select(func.count())
            .select_from(SecurityAuditEvent)
            .where(
                SecurityAuditEvent.event_type == EXPORT_EVENT,
                SecurityAuditEvent.actor_user_id == user_id,
                SecurityAuditEvent.occurred_at > since,
            )
        )
        or 0
    )


async def fetch_slices(
    clients: Mapping[str, Any], user_id: UUID, *, request_id: str | None
) -> dict[str, Any]:
    """Read each service's slice with the workload client; any failure is `SliceUnavailable`."""
    slices: dict[str, Any] = {}
    for service in SLICE_SERVICES:
        client = clients.get(service)
        if client is None:
            raise SliceUnavailable(service)
        try:
            response = await client.get_json(
                f"/internal/v1/personal-data/{user_id}",
                operation=f"{service}.personal_data.read",
                expected_statuses={200},
                request_id=request_id,
            )
            body = response.json()
            data = body["data"]
            if body.get("service") != service or not isinstance(data, dict):
                raise ValueError("unexpected slice shape")
        except Exception:  # Upstream detail stays out of the response and the logs.
            raise SliceUnavailable(service) from None
        slices[service] = data
    return slices


async def build_document(
    session: AsyncSession, user: User, slices: Mapping[str, Any], *, now: datetime | None = None
) -> dict[str, Any]:
    """The JSON export: identity's own data plus every slice, under a `schemaVersion`."""
    acceptances = await session.scalars(
        select(AgreementAcceptance)
        .where(AgreementAcceptance.user_id == user.id)
        .order_by(AgreementAcceptance.agreement_version)
    )
    pending = await session.scalar(select(EmailChange).where(EmailChange.user_id == user.id))
    pending_change = None
    if pending is not None and _aware(pending.expires_at) > datetime.now(UTC):
        pending_change = {
            "newEmail": pending.new_email,
            "expiresAt": _iso(pending.expires_at),
        }
    return {
        "schemaVersion": SCHEMA_VERSION,
        "generatedAt": _iso(now or datetime.now(UTC)),
        "profile": {
            "id": str(user.id),
            "email": user.email,
            "displayName": user.display_name,
            "givenName": user.given_name,
            "familyName": user.family_name,
            "publicDisplayName": user.public_display_name,
            "phone": user.phone,
            "address": address_of(user),
            "birthDate": user.birth_date.isoformat() if user.birth_date else None,
            "pendingEmailChange": pending_change,
            "preferredLanguage": user.preferred_language,
            "createdAt": _iso(user.created_at),
        },
        "preferences": {"preferredLanguage": user.preferred_language},
        "agreementAcceptances": [
            {
                "version": acceptance.agreement_version,
                "acceptedAt": _iso(acceptance.accepted_at),
                "method": acceptance.method,
            }
            for acceptance in acceptances
        ],
        **{service: slices[service] for service in SLICE_SERVICES},
    }


_TEXT = {
    "fr": {
        "title": "Vos données personnelles",
        "generated": "Généré le",
        "profile": "Profil",
        "preferences": "Préférences",
        "agreementAcceptances": "Acceptations du contrat",
        "studio": "Réservations et présences",
        "commerce": "Cartes, paiements et remboursements",
        "notifications": "Notifications",
        "empty": "Aucune donnée.",
        "keys": {
            "id": "Identifiant",
            "email": "Courriel",
            "pendingEmailChange": "Changement de courriel en attente",
            "newEmail": "Nouveau courriel",
            "expiresAt": "Expire le",
            "displayName": "Nom",
            "givenName": "Prénom",
            "familyName": "Nom de famille",
            "phone": "Téléphone",
            "address": "Adresse",
            "birthDate": "Date de naissance",
            "preferredLanguage": "Langue",
            "createdAt": "Compte créé le",
            "version": "Version",
            "acceptedAt": "Acceptée le",
            "method": "Méthode",
            "bookings": "Réservations",
            "waitlistEntries": "Liste d'attente",
            "attendance": "Présences",
            "passes": "Cartes",
            "history": "Historique",
            "payments": "Paiements",
            "refunds": "Remboursements",
            "vouchersUsed": "Bons utilisés",
            "preferences": "Préférences",
            "devices": "Appareils",
        },
    },
    "en": {
        "title": "Your personal data",
        "generated": "Generated on",
        "profile": "Profile",
        "preferences": "Preferences",
        "agreementAcceptances": "Agreement acceptances",
        "studio": "Bookings and attendance",
        "commerce": "Passes, payments and refunds",
        "notifications": "Notifications",
        "empty": "No data.",
        "keys": {
            "id": "Identifier",
            "email": "Email",
            "pendingEmailChange": "Pending email change",
            "newEmail": "New email",
            "expiresAt": "Expires on",
            "displayName": "Name",
            "givenName": "Given name",
            "familyName": "Family name",
            "phone": "Phone",
            "address": "Address",
            "birthDate": "Birth date",
            "preferredLanguage": "Language",
            "createdAt": "Account created on",
            "version": "Version",
            "acceptedAt": "Accepted on",
            "method": "Method",
            "bookings": "Bookings",
            "waitlistEntries": "Waitlist entries",
            "attendance": "Attendance",
            "passes": "Passes",
            "history": "History",
            "payments": "Payments",
            "refunds": "Refunds",
            "vouchersUsed": "Vouchers used",
            "preferences": "Preferences",
            "devices": "Devices",
        },
    },
}


def _cell(value: Any) -> str:
    return escape(str(value)[:_MAX_CELL])


def _lines(value: Any, keys: Mapping[str, str]) -> list[str]:
    """One readable line per record: `Label: value` pairs joined with a separator."""
    if isinstance(value, Mapping):
        return [" · ".join(f"<b>{_cell(keys.get(k, k))}</b>: {_cell(v)}" for k, v in value.items())]
    return [_cell(value)]


def render_pdf(document: Mapping[str, Any], language: str) -> bytes:
    """A readable summary in the student's language (ReportLab, in memory)."""
    text = _TEXT.get(language, _TEXT["fr"])
    keys = text["keys"]
    styles = getSampleStyleSheet()
    story: list[Any] = [
        Paragraph(escape(text["title"]), styles["Title"]),
        Paragraph(f"{text['generated']} {_cell(document['generatedAt'])}", styles["Normal"]),
        Spacer(1, 0.5 * cm),
    ]

    def section(heading: str, content: Any) -> None:
        story.append(Paragraph(escape(heading), styles["Heading2"]))
        records = content if isinstance(content, list) else [content]
        if not content:
            story.append(Paragraph(escape(text["empty"]), styles["Italic"]))
        for record in records:
            for line in _lines(record, keys):
                story.append(Paragraph(line, styles["BodyText"]))

    profile = dict(document["profile"])
    address = profile.get("address")
    if isinstance(address, Mapping):  # One readable line instead of a nested record.
        profile["address"] = ", ".join(str(part) for part in address.values() if part)
    pending_change = profile.get("pendingEmailChange")
    if isinstance(pending_change, Mapping):  # One readable line instead of a nested record.
        profile["pendingEmailChange"] = "{} ({} {})".format(
            pending_change["newEmail"], keys["expiresAt"], pending_change["expiresAt"]
        )
    elif pending_change is None:
        del profile["pendingEmailChange"]
    section(text["profile"], profile)
    section(text["preferences"], document["preferences"])
    section(text["agreementAcceptances"], document["agreementAcceptances"])
    for service in SLICE_SERVICES:
        story.append(Paragraph(escape(text[service]), styles["Heading2"]))
        data = document[service]
        if not any(data.values()):
            story.append(Paragraph(escape(text["empty"]), styles["Italic"]))
        for name, content in data.items():
            story.append(Paragraph(f"<b>{_cell(keys.get(name, name))}</b>", styles["Heading3"]))
            records = content if isinstance(content, list) else [content]
            if not content:
                story.append(Paragraph(escape(text["empty"]), styles["Italic"]))
            for record in records:
                for line in _lines(record, keys):
                    story.append(Paragraph(line, styles["BodyText"]))

    buffer = io.BytesIO()
    SimpleDocTemplate(
        buffer,
        pagesize=A4,
        title=text["title"],
        author="Iris",
        pageCompression=0,
        invariant=1,
    ).build(story)
    return buffer.getvalue()
