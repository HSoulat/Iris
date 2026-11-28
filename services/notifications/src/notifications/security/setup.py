"""Load notifications user, authority, workload, and internal-client configuration."""

import os
from uuid import UUID

import httpx
from fastapi import FastAPI
from iris_events import ClientCredentialsTokenProvider, internal_client_from_environment
from iris_security.principal import IdentityAuthority, UserOIDCSettings, UserTokenVerifier
from iris_security.workload import WorkloadOIDCSettings, WorkloadOIDCTokenVerifier


def configure_security(app: FastAPI, http_client: httpx.AsyncClient) -> None:
    """Place trust settings on app state; unconfigured components fail closed per request."""
    user_settings = UserOIDCSettings.from_environment()
    app.state.user_token_verifier = UserTokenVerifier(user_settings) if user_settings else None
    workload_settings = WorkloadOIDCSettings.from_environment()
    app.state.workload_token_verifier = (
        WorkloadOIDCTokenVerifier(workload_settings) if workload_settings else None
    )
    token_provider = ClientCredentialsTokenProvider.from_environment(http_client)
    identity_client = internal_client_from_environment("IDENTITY", token_provider, http_client)
    # Profile lookups: recipient email and language, and the test-account flag (feature 003).
    app.state.identity_client = identity_client
    studio_id = os.environ.get("IRIS_STUDIO_ID")
    app.state.identity_authority = (
        IdentityAuthority(identity_client, UUID(studio_id))
        if identity_client is not None and studio_id
        else None
    )
    app.state.notifications_client = internal_client_from_environment(
        "NOTIFICATIONS", token_provider, http_client
    )
    # Refund state for the refund email: events are hints, commerce is the authority (FR-066).
    app.state.commerce_client = internal_client_from_environment(
        "COMMERCE", token_provider, http_client
    )
    # English on/off for the delivery language (FR-057); unset means French only.
    app.state.studio_client = internal_client_from_environment(
        "STUDIO", token_provider, http_client
    )
