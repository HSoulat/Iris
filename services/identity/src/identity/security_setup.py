"""Load identity's OIDC user verifier and workload trust settings."""

import httpx
from fastapi import FastAPI
from iris_events import ClientCredentialsTokenProvider, internal_client_from_environment
from iris_security.workload import WorkloadOIDCSettings, WorkloadOIDCTokenVerifier

from identity.auth.oidc import OIDCSettings, OIDCTokenVerifier, OIDCWebClient, WebClientSettings
from identity.keycloak_admin import KeycloakAdminClient, KeycloakAdminSettings


def configure_security(app: FastAPI, http_client: httpx.AsyncClient | None = None) -> None:
    """Place verifiers on app state; unconfigured components fail closed per request."""
    app.state.oidc_web_client = None
    try:
        oidc_settings = OIDCSettings.from_environment()
        app.state.oidc_verifier = OIDCTokenVerifier(oidc_settings)
    except KeyError:
        oidc_settings = None
        app.state.oidc_verifier = None
    web_settings = WebClientSettings.from_environment() if oidc_settings else None
    if web_settings is not None and http_client is not None and oidc_settings is not None:
        app.state.oidc_web_client = OIDCWebClient(
            oidc_settings,
            client_secret=web_settings.client_secret,
            redirect_uri=f"{web_settings.web_origin}/api/v1/auth/callback",
            http=http_client,
            internal_base_url=web_settings.internal_base_url,
        )
    workload_settings = WorkloadOIDCSettings.from_environment()
    app.state.workload_token_verifier = (
        WorkloadOIDCTokenVerifier(workload_settings) if workload_settings else None
    )
    app.state.mfa_provider = None  # Set once the identity provider decision is recorded.
    keycloak_settings = KeycloakAdminSettings.from_environment()
    app.state.keycloak_admin = (
        KeycloakAdminClient(keycloak_settings, http_client)
        if keycloak_settings and http_client is not None
        else None
    )
    if http_client is not None:
        token_provider = ClientCredentialsTokenProvider.from_environment(http_client)
        app.state.studio_client = internal_client_from_environment(
            "STUDIO", token_provider, http_client
        )
        app.state.commerce_client = internal_client_from_environment(
            "COMMERCE", token_provider, http_client
        )
        app.state.notifications_client = internal_client_from_environment(
            "NOTIFICATIONS", token_provider, http_client
        )
    else:
        app.state.studio_client = None
        app.state.commerce_client = None
