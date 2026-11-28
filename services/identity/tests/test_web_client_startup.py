"""Feature 014: identity refuses to start when web sign-in lacks its client secret."""

import asyncio

import pytest
from fastapi import FastAPI

import identity.main as service_main
from identity.auth.oidc import WebClientSettings
from identity.security_setup import configure_security

OIDC_ENV = {
    "OIDC_ISSUER": "https://auth.example.test/realms/iris",
    "OIDC_JWKS_URL": "https://auth.example.test/realms/iris/protocol/openid-connect/certs",
    "OIDC_API_AUDIENCE": "iris-api",
    "OIDC_WEB_CLIENT_ID": "iris-web",
}


@pytest.fixture
def web_env(monkeypatch: pytest.MonkeyPatch) -> pytest.MonkeyPatch:
    for key, value in OIDC_ENV.items():
        monkeypatch.setenv(key, value)
    monkeypatch.setenv("IRIS_WEB_ORIGIN", "https://iris.example.test")
    monkeypatch.delenv("OIDC_WEB_CLIENT_SECRET", raising=False)
    return monkeypatch


def test_web_origin_without_client_secret_is_rejected(web_env: pytest.MonkeyPatch) -> None:
    with pytest.raises(ValueError, match="OIDC_WEB_CLIENT_SECRET"):
        WebClientSettings.from_environment()


def test_configure_security_refuses_web_origin_without_client_secret(
    web_env: pytest.MonkeyPatch,
) -> None:
    with pytest.raises(ValueError, match="OIDC_WEB_CLIENT_SECRET"):
        configure_security(FastAPI())


def test_lifespan_startup_fails_without_client_secret(web_env: pytest.MonkeyPatch) -> None:
    web_env.setenv("IRIS_ENV", "development")
    web_env.setattr(service_main, "configure_logging", lambda: None)
    web_env.setattr(service_main, "configure_tracing", lambda *args, **kwargs: None)

    async def start() -> None:
        async with service_main.lifespan(FastAPI()):
            raise AssertionError("lifespan must not yield without the client secret")

    with pytest.raises(ValueError, match="OIDC_WEB_CLIENT_SECRET"):
        asyncio.run(start())


def test_client_secret_allows_web_sign_in_to_start(web_env: pytest.MonkeyPatch) -> None:
    web_env.setenv("OIDC_WEB_CLIENT_SECRET", "fake-client-secret")
    settings = WebClientSettings.from_environment()

    assert settings is not None
    assert settings.web_origin == "https://iris.example.test"
    assert "fake-client-secret" not in repr(settings)


def test_no_web_origin_means_no_web_client(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("IRIS_WEB_ORIGIN", raising=False)
    monkeypatch.delenv("OIDC_WEB_CLIENT_SECRET", raising=False)

    assert WebClientSettings.from_environment() is None
