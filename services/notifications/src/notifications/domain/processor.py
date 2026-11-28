"""In-process loop that processes the inbox and attempts due deliveries."""

from __future__ import annotations

import asyncio
import logging
from uuid import UUID

from notifications import db
from notifications.commerce_client import CommerceRefunds
from notifications.domain.delivery import process_inbox, send_due
from notifications.domain.live_hub import hub
from notifications.studio_client import StudioLanguageSettings

logger = logging.getLogger(__name__)
_INTERVAL_SECONDS = 1.0


async def run_forever(state) -> None:
    """Poll often enough for the five-second live-update objective (SC-024)."""

    async def lookup_profile(user_id: UUID) -> dict | None:
        client = getattr(state, "identity_client", None)
        if client is None:
            return None
        response = await client.post_json(
            "/internal/v1/users/profiles",
            {"userIds": [str(user_id)]},
            operation="identity.profiles.read",
            expected_statuses={200},
        )
        items = response.json().get("items", [])
        return items[0] if items else None

    async def lookup_email(user_id: UUID) -> str | None:
        profile = await lookup_profile(user_id)
        return profile["email"] if profile else None

    async def lookup_language(user_id: UUID) -> str | None:
        profile = await lookup_profile(user_id)
        return profile.get("preferredLanguage") if profile else None

    async def lookup_refund(refund_id: UUID):
        return await CommerceRefunds(getattr(state, "commerce_client", None)).get_refund(refund_id)

    studio_settings = StudioLanguageSettings(getattr(state, "studio_client", None))
    commerce_configured = getattr(state, "commerce_client", None) is not None

    while True:
        try:
            if db.session_factory is not None:
                async with db.session_factory() as session:
                    await process_inbox(
                        session,
                        hub,
                        lookup_language,
                        lookup_refund if commerce_configured else None,
                        studio_settings.secondary_language_enabled,
                    )
                async with db.session_factory() as session:
                    await send_due(
                        session,
                        email_sender=getattr(state, "email_sender", None),
                        push_sender=getattr(state, "push_sender", None),
                        lookup_email=lookup_email,
                        lookup_refund=lookup_refund,
                    )
        except Exception:
            logger.exception("Notification processing iteration failed")
        await asyncio.sleep(_INTERVAL_SECONDS)
