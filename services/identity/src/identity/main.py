"""HTTP application entry point for the Iris identity service."""

import logging
from contextlib import asynccontextmanager

import httpx
from fastapi import FastAPI
from fastapi.responses import JSONResponse
from iris_security.environment import assert_startup_configuration
from iris_security.principal import install_agreement_gate_handler
from iris_security.tls import ssl_context

from identity.api.middleware import configure_api
from identity.db import database_ready, dispose_database
from identity.observability import (
    configure_logging,
    configure_observability,
    configure_tracing,
    shutdown_tracing,
)
from identity.security_setup import configure_security

logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(application: FastAPI):
    """Release service-owned database resources on shutdown."""
    assert_startup_configuration(logger)
    configure_logging()
    configure_tracing("identity")
    http_client = httpx.AsyncClient(timeout=5, trust_env=False, verify=ssl_context())
    configure_security(application, http_client)
    try:
        yield
    finally:
        try:
            await http_client.aclose()
            await dispose_database()
        finally:
            shutdown_tracing()


app = FastAPI(title="Iris Identity API", version="1.0.0", lifespan=lifespan)
configure_api(app)
install_agreement_gate_handler(app)
configure_security(app)
configure_observability(app)


@app.get("/health/live", tags=["health"])
def liveness() -> dict[str, str]:
    """Report that the service process can respond to requests."""
    return {"status": "ok"}


@app.get("/health/ready", tags=["health"])
async def readiness() -> JSONResponse:
    """Report ready only after the identity database can respond."""
    if not await database_ready():
        return JSONResponse(status_code=503, content={"status": "not_ready"})
    return JSONResponse(status_code=200, content={"status": "ok"})
