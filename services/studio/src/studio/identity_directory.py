"""REST client for the public teacher profile projection owned by Identity."""

import os
from uuid import UUID

import httpx
from fastapi import Request
from iris_security.tls import ssl_context

_REQUEST_TIMEOUT_SECONDS = 0.5
CONTACTS_OPERATION = "identity.contacts.read"
CONTACTS_PATH = "/internal/v1/users/contacts"


class IdentityDirectoryUnavailable(Exception):
    """The identity service did not return a valid active-teacher projection."""


class IdentityDirectory:
    """Fetch public display names from Identity without reading its database."""

    def __init__(
        self,
        base_url: str | None = None,
        transport: httpx.AsyncBaseTransport | None = None,
        client=None,
    ) -> None:
        # ``client`` is the workload-authenticated internal client; contacts need it.
        self.client = client
        self.base_url = base_url if base_url is not None else os.getenv("IDENTITY_API_BASE_URL")
        self.transport = transport

    async def get_teacher_display_names(
        self, studio_id: UUID, teacher_ids: set[UUID]
    ) -> dict[UUID, str]:
        """Resolve the requested active teacher IDs or fail the public projection."""
        names = await self.get_active_teacher_names(studio_id, teacher_ids)
        if names.keys() != teacher_ids:
            raise IdentityDirectoryUnavailable("Identity returned an incomplete teacher response")
        return names

    async def get_active_teacher_names(
        self, studio_id: UUID, teacher_ids: set[UUID]
    ) -> dict[UUID, str]:
        """Resolve the teachers Identity still lists as active; others are omitted."""
        if not self.base_url:
            raise IdentityDirectoryUnavailable("IDENTITY_API_BASE_URL is not configured")
        if not teacher_ids:
            return {}

        params = [("studioId", str(studio_id))]
        params.extend(("ids", str(teacher_id)) for teacher_id in sorted(teacher_ids))
        try:
            async with httpx.AsyncClient(
                timeout=_REQUEST_TIMEOUT_SECONDS,
                trust_env=False,
                verify=ssl_context(),
                transport=self.transport,
            ) as client:
                response = await client.get(
                    f"{self.base_url.rstrip('/')}/api/v1/public/teachers",
                    params=params,
                )
                response.raise_for_status()
                payload = response.json()
        except (httpx.HTTPError, ValueError) as error:
            raise IdentityDirectoryUnavailable("Identity teacher lookup failed") from error

        if not isinstance(payload, dict) or not isinstance(payload.get("items"), list):
            raise IdentityDirectoryUnavailable("Identity returned an invalid teacher response")

        names: dict[UUID, str] = {}
        try:
            for item in payload["items"]:
                if not isinstance(item, dict):
                    raise ValueError("Teacher item must be an object")
                teacher_id = UUID(item["id"])
                display_name = item["displayName"]
                if not isinstance(display_name, str) or not display_name.strip():
                    raise ValueError("Teacher display name must be a non-empty string")
                if teacher_id not in teacher_ids or teacher_id in names:
                    raise ValueError("Identity returned an unexpected or duplicate teacher")
                names[teacher_id] = display_name
        except (KeyError, TypeError, ValueError) as error:
            raise IdentityDirectoryUnavailable(
                "Identity returned an invalid teacher response"
            ) from error
        return names

    async def lookup_contacts(self, ids: set[UUID]) -> dict[UUID, dict]:
        """Resolve phone, address and birth date per user; unknown ids are omitted.

        Sends the ``identity.contacts.read`` workload token. Any failure raises
        ``IdentityDirectoryUnavailable``; contact values are never logged.
        """
        if not ids:
            return {}
        payload = {"ids": [str(user_id) for user_id in sorted(ids)]}
        try:
            if self.client is not None:
                response = await self.client.post_json(
                    CONTACTS_PATH,
                    payload,
                    operation=CONTACTS_OPERATION,
                    expected_statuses={200},
                )
                body = response.json()
            else:
                if not self.base_url:
                    raise IdentityDirectoryUnavailable("IDENTITY_API_BASE_URL is not configured")
                async with httpx.AsyncClient(
                    timeout=_REQUEST_TIMEOUT_SECONDS,
                    trust_env=False,
                    verify=ssl_context(),
                    transport=self.transport,
                ) as http:
                    response = await http.post(
                        f"{self.base_url.rstrip('/')}{CONTACTS_PATH}", json=payload
                    )
                    response.raise_for_status()
                    body = response.json()
            result: dict[UUID, dict] = {}
            for item in body["items"]:
                user_id = UUID(item["id"])
                if user_id not in ids:
                    raise ValueError("unexpected user")
                result[user_id] = item
            return result
        except IdentityDirectoryUnavailable:
            raise
        except Exception as error:  # Any failure fails closed without upstream detail.
            raise IdentityDirectoryUnavailable("Identity contact lookup failed") from error


def get_identity_directory(request: Request) -> IdentityDirectory:
    """Provide the configured Identity REST client to class and roster routes."""
    return IdentityDirectory(client=getattr(request.app.state, "identity_client", None))


AUDIT_OPERATION = "identity.audit.write"


class AuditUnavailable(Exception):
    """The audit event was not recorded; the support action must not run (503)."""


class IdentityAudit:
    """Record security events in Identity's log through the authenticated internal client."""

    def __init__(self, client) -> None:
        self.client = client

    async def record_audit(
        self,
        event_type: str,
        *,
        actor_id: UUID,
        request_id: str,
        metadata: dict[str, str | int],
    ) -> None:
        """Record one event, or raise AuditUnavailable for any outcome but 201."""
        if self.client is None:
            raise AuditUnavailable("Identity internal client is not configured")
        try:
            await self.client.post_json(
                "/internal/v1/security-audit-events",
                {
                    "eventType": event_type,
                    "actorId": str(actor_id),
                    "requestId": request_id,
                    "metadata": metadata,
                },
                operation=AUDIT_OPERATION,
                expected_statuses={201},
                request_id=request_id,
            )
        except (httpx.HTTPError, RuntimeError, ValueError) as error:
            raise AuditUnavailable("Identity audit write failed") from error
