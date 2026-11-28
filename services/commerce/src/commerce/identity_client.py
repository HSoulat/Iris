"""Commerce's REST client for identity-owned profiles and the security log (never identity's
database). Report names come from here at generation time (FR-031); finance and support
actions are audited here first and fail closed (FR-034, FR-058, research §4 and §14)."""

from __future__ import annotations

from collections.abc import Collection
from dataclasses import dataclass
from typing import Any
from uuid import UUID

import httpx

PROFILES_OPERATION = "identity.profiles.read"
AUDIT_OPERATION = "identity.audit.write"


class IdentityUnavailable(Exception):
    """Identity did not answer authoritatively."""


class AuditUnavailable(IdentityUnavailable):
    """The audit event was not recorded; the caller must not perform the action (503)."""


@dataclass(frozen=True, slots=True)
class Profile:
    """Name, email, and saved language of one identity user."""

    user_id: UUID
    display_name: str
    email: str
    preferred_language: str


class IdentityClient:
    """Wrap the authenticated internal client with profile and audit outcomes."""

    def __init__(self, client) -> None:
        self.client = client

    async def lookup_profiles(self, user_ids: Collection[UUID]) -> dict[UUID, Profile]:
        """Return the profiles identity still knows; unknown (deleted) IDs are omitted."""
        if not user_ids:
            return {}
        response = await self._post(
            "/internal/v1/users/profiles",
            {"userIds": [str(user_id) for user_id in sorted(set(user_ids))]},
            operation=PROFILES_OPERATION,
            expected={200},
            error=IdentityUnavailable,
        )
        try:
            return {
                UUID(item["id"]): Profile(
                    user_id=UUID(item["id"]),
                    display_name=str(item["displayName"]),
                    email=str(item["email"]),
                    preferred_language=item.get("preferredLanguage", "fr"),
                )
                for item in response.json()["items"]
            }
        except (KeyError, TypeError, ValueError) as error:
            raise IdentityUnavailable("Identity returned an invalid profile response") from error

    async def record_audit(
        self,
        event_type: str,
        *,
        actor_id: UUID,
        request_id: str,
        metadata: dict[str, str | int],
    ) -> None:
        """Record one security event, or raise AuditUnavailable for any outcome but 201."""
        await self._post(
            "/internal/v1/security-audit-events",
            {
                "eventType": event_type,
                "actorId": str(actor_id),
                "requestId": request_id,
                "metadata": metadata,
            },
            operation=AUDIT_OPERATION,
            expected={201},
            error=AuditUnavailable,
            request_id=request_id,
        )

    async def _post(
        self,
        path: str,
        payload: dict[str, Any],
        *,
        operation: str,
        expected: set[int],
        error: type[IdentityUnavailable],
        request_id: str | None = None,
    ) -> httpx.Response:
        if self.client is None:
            raise error("Identity internal client is not configured")
        try:
            return await self.client.post_json(
                path,
                payload,
                operation=operation,
                expected_statuses=expected,
                request_id=request_id,
            )
        except (httpx.HTTPError, RuntimeError, ValueError) as failure:
            raise error("Identity request failed") from failure
