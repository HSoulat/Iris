"""Opt-in live test of the Keycloak admin adapter (writes to a real realm).

Skipped unless ``IDENTITY_TEST_KEYCLOAK_URL`` (HTTPS base URL) and
``IDENTITY_TEST_KEYCLOAK_SECRET`` (secret of the admin service-account client) are set.
Optional: ``IDENTITY_TEST_KEYCLOAK_REALM`` (default ``iris-development``) and
``IDENTITY_TEST_KEYCLOAK_CLIENT_ID`` (default ``iris-identity-admin``). The client needs the
``realm-management`` roles ``manage-users`` and ``view-users``. Throwaway users are always
deleted in teardown.
"""

import asyncio
import os
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

import httpx
import pytest

from identity.keycloak_admin import (
    EmailUpdateResult,
    KeycloakAdminClient,
    KeycloakAdminSettings,
)

_URL = os.environ.get("IDENTITY_TEST_KEYCLOAK_URL", "")
_SECRET = os.environ.get("IDENTITY_TEST_KEYCLOAK_SECRET", "")
_REALM = os.environ.get("IDENTITY_TEST_KEYCLOAK_REALM", "iris-development")
_CLIENT_ID = os.environ.get("IDENTITY_TEST_KEYCLOAK_CLIENT_ID", "iris-identity-admin")

pytestmark = pytest.mark.skipif(
    not (_URL and _SECRET),
    reason="IDENTITY_TEST_KEYCLOAK_URL and IDENTITY_TEST_KEYCLOAK_SECRET not set",
)


@asynccontextmanager
async def _throwaway_user(
    http: httpx.AsyncClient, headers: dict[str, str], tag: str
) -> AsyncIterator[tuple[str, str]]:
    """Create a user, yield (subject, original email), and always delete it afterwards."""
    base = f"{_URL.rstrip('/')}/admin/realms/{_REALM}/users"
    name = f"iris-live-{tag}-{uuid.uuid4().hex[:10]}"
    original = f"{name}@example.invalid"
    created = await http.post(
        base,
        headers=headers,
        json={"username": name, "email": original, "enabled": True, "emailVerified": False},
    )
    assert created.status_code == 201, created.status_code
    subject = created.headers["Location"].rstrip("/").rsplit("/", 1)[-1]
    try:
        yield subject, original
    finally:
        await http.delete(f"{base}/{subject}", headers=headers)


def test_email_update_against_live_keycloak() -> None:
    async def scenario() -> None:
        settings = KeycloakAdminSettings(_URL, _REALM, _CLIENT_ID, _SECRET)
        async with httpx.AsyncClient(timeout=10.0) as http:
            token_response = await http.post(
                f"{_URL.rstrip('/')}/realms/{_REALM}/protocol/openid-connect/token",
                data={
                    "grant_type": "client_credentials",
                    "client_id": _CLIENT_ID,
                    "client_secret": _SECRET,
                },
            )
            assert token_response.status_code == 200
            headers = {"Authorization": f"Bearer {token_response.json()['access_token']}"}
            adapter = KeycloakAdminClient(settings, http)
            users = f"{_URL.rstrip('/')}/admin/realms/{_REALM}/users"

            async with (
                _throwaway_user(http, headers, "a") as (subject_a, original_a),
                _throwaway_user(http, headers, "b") as (subject_b, _original_b),
            ):
                new_email = f"changed-{uuid.uuid4().hex[:10]}@example.invalid"
                assert await adapter.update_email(subject_a, new_email) is EmailUpdateResult.UPDATED

                read = await http.get(f"{users}/{subject_a}", headers=headers)
                assert read.status_code == 200
                assert read.json()["email"] == new_email
                assert read.json()["emailVerified"] is True

                # Address already used by the other user (original address of user A is free now).
                taken = await adapter.update_email(subject_b, new_email)
                assert taken is EmailUpdateResult.ADDRESS_UNAVAILABLE
                assert original_a != new_email

    asyncio.run(scenario())
