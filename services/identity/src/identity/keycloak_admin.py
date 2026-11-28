"""Keycloak admin API adapter: updates a user's email on behalf of the email-change flow.

The adapter uses the ``iris-identity-admin`` service account (client credentials). It fetches
its own admin token, caches it until shortly before expiry and refetches once on a 401.
Only the outcome and latency are logged, never the email address or any token.
"""

import logging
import os
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from enum import StrEnum
from urllib.parse import quote, urlparse

import httpx
from iris_security.environment import Environment, current_environment, mfa_optional_effective

logger = logging.getLogger("identity.keycloak_admin")

_ENV_NAMES = (
    "KEYCLOAK_ADMIN_BASE_URL",
    "KEYCLOAK_ADMIN_REALM",
    "KEYCLOAK_ADMIN_CLIENT_ID",
    "KEYCLOAK_ADMIN_CLIENT_SECRET",
)
_TOKEN_EXPIRY_MARGIN_SECONDS = 30.0
STAFF_ROLE = "iris-staff"
STAFF_REQUIRED_ACTIONS = ("CONFIGURE_TOTP", "CONFIGURE_RECOVERY_AUTHN_CODES")


class EmailUpdateResult(StrEnum):
    """Outcome of a Keycloak email update."""

    UPDATED = "updated"
    ADDRESS_UNAVAILABLE = "address_unavailable"  # Keycloak answered 409
    SERVICE_UNAVAILABLE = "service_unavailable"  # 5xx, timeout, network or token failure


@dataclass(frozen=True, slots=True)
class KeycloakAdminSettings:
    """Keycloak admin API location and service-account credentials."""

    base_url: str
    realm: str
    client_id: str
    client_secret: str = field(repr=False)

    def __post_init__(self) -> None:
        for name in ("base_url", "realm", "client_id", "client_secret"):
            if not getattr(self, name):
                raise ValueError(f"Keycloak admin {name} must be configured")
        scheme = urlparse(self.base_url).scheme
        # Development and test deploys may use Keycloak's in-cluster HTTP service.
        local = current_environment() in {Environment.DEVELOPMENT, Environment.TEST}
        if scheme != "https" and not (local and scheme == "http"):
            raise ValueError("Keycloak admin base URL must use HTTPS")

    @classmethod
    def from_environment(cls) -> "KeycloakAdminSettings | None":
        """Return None when wholly unconfigured; raise when only partly configured."""
        values = [os.environ.get(name, "") for name in _ENV_NAMES]
        if not any(values):
            return None
        return cls(*values)


class KeycloakAdminClient:
    """Minimal Keycloak admin client limited to the email update."""

    def __init__(
        self,
        settings: KeycloakAdminSettings,
        http_client: httpx.AsyncClient,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._settings = settings
        self._http = http_client
        self._clock = clock
        self._token: str | None = None
        self._token_expires_at = 0.0

    async def update_email(self, subject: str, email: str) -> EmailUpdateResult:
        """Set the user's email (marked verified) in Keycloak and classify the outcome."""
        started = time.perf_counter()
        result = await self._update_email(subject, email)
        logger.info(
            "keycloak_email_update",
            extra={
                "outcome": result.value,
                "latency_ms": round((time.perf_counter() - started) * 1000, 1),
            },
        )
        return result

    async def _update_email(self, subject: str, email: str) -> EmailUpdateResult:
        url = (
            f"{self._settings.base_url.rstrip('/')}/admin/realms/"
            f"{quote(self._settings.realm, safe='')}/users/{quote(subject, safe='')}"
        )
        body = {"email": email, "emailVerified": True}
        try:
            for attempt in range(2):
                token = await self._access_token(force=attempt > 0)
                if token is None:
                    return EmailUpdateResult.SERVICE_UNAVAILABLE
                response = await self._http.put(
                    url, json=body, headers={"Authorization": f"Bearer {token}"}
                )
                if response.status_code == 401 and attempt == 0:
                    continue
                return self._classify(response.status_code)
        except httpx.HTTPError:
            return EmailUpdateResult.SERVICE_UNAVAILABLE
        return EmailUpdateResult.SERVICE_UNAVAILABLE

    async def end_user_session(self, session_id: str) -> bool:
        """End a Keycloak user session; True on 2xx or 404 (already gone), else False.

        Best-effort and never raises: sign-out must succeed on the Iris side regardless.
        """
        url = (
            f"{self._settings.base_url.rstrip('/')}/admin/realms/"
            f"{quote(self._settings.realm, safe='')}/sessions/{quote(session_id, safe='')}"
        )
        try:
            for attempt in range(2):
                token = await self._access_token(force=attempt > 0)
                if token is None:
                    return False
                response = await self._http.delete(
                    url, headers={"Authorization": f"Bearer {token}"}
                )
                if response.status_code == 401 and attempt == 0:
                    continue
                return 200 <= response.status_code < 300 or response.status_code == 404
        except httpx.HTTPError:
            return False
        return False

    async def grant_staff_role(self, subject: str) -> bool:
        """Grant ``iris-staff`` and, unless the second factor is optional (development or
        test, T044), add the required actions that enrol OTP and recovery codes. True on
        success, False on any failure; never raises."""
        root = (
            f"{self._settings.base_url.rstrip('/')}/admin/realms/"
            f"{quote(self._settings.realm, safe='')}"
        )
        user_url = f"{root}/users/{quote(subject, safe='')}"
        try:
            token = await self._access_token(force=False)
            if token is None:
                return False
            headers = {"Authorization": f"Bearer {token}"}
            role = await self._http.get(f"{root}/roles/{STAFF_ROLE}", headers=headers)
            if role.status_code != 200:
                return False
            mapped = await self._http.post(
                f"{user_url}/role-mappings/realm", json=[role.json()], headers=headers
            )
            if not 200 <= mapped.status_code < 300:
                return False
            if mfa_optional_effective():
                return True
            user = await self._http.get(user_url, headers=headers)
            if user.status_code != 200:
                return False
            actions = list(user.json().get("requiredActions") or [])
            actions += [a for a in STAFF_REQUIRED_ACTIONS if a not in actions]
            updated = await self._http.put(
                user_url, json={"requiredActions": actions}, headers=headers
            )
            return 200 <= updated.status_code < 300
        except (httpx.HTTPError, ValueError):
            return False

    @staticmethod
    def _classify(status: int) -> EmailUpdateResult:
        if 200 <= status < 300:
            return EmailUpdateResult.UPDATED
        if status == 409:
            return EmailUpdateResult.ADDRESS_UNAVAILABLE
        return EmailUpdateResult.SERVICE_UNAVAILABLE

    async def _access_token(self, *, force: bool) -> str | None:
        if not force and self._token and self._clock() < self._token_expires_at:
            return self._token
        self._token = None
        response = await self._http.post(
            f"{self._settings.base_url.rstrip('/')}/realms/"
            f"{quote(self._settings.realm, safe='')}/protocol/openid-connect/token",
            data={
                "grant_type": "client_credentials",
                "client_id": self._settings.client_id,
                "client_secret": self._settings.client_secret,
            },
        )
        if response.status_code != 200:
            return None
        try:
            payload = response.json()
            token = str(payload["access_token"])
            lifetime = float(payload.get("expires_in", 60))
        except (ValueError, KeyError, TypeError):
            return None
        self._token = token
        self._token_expires_at = self._clock() + max(lifetime - _TOKEN_EXPIRY_MARGIN_SECONDS, 0.0)
        return token
