"""HTTP application entry point for the Iris notifications service."""

import asyncio
import contextlib
import logging
import os
from contextlib import asynccontextmanager

import httpx
from fastapi import FastAPI
from fastapi.responses import JSONResponse
from iris_security.environment import assert_startup_configuration
from iris_security.principal import install_agreement_gate_handler
from iris_security.tls import ssl_context
from iris_security.workload import WorkloadOIDCSettings, WorkloadOIDCTokenVerifier

from notifications.api.account_emails import router as account_emails_router
from notifications.api.device_registrations import router as devices_router
from notifications.api.internal_events import router as internal_events_router
from notifications.api.invitation_emails import router as invitation_emails_router
from notifications.api.middleware import configure_api
from notifications.api.personal_data import router as personal_data_router
from notifications.api.realtime import router as realtime_router
from notifications.db import database_ready, dispose_database
from notifications.domain.live_hub import hub
from notifications.domain.processor import run_forever
from notifications.observability import (
    configure_logging,
    configure_observability,
    configure_tracing,
    shutdown_tracing,
)
from notifications.security.setup import configure_security

logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(application: FastAPI):
    """Start live fan-out and delivery processing; release resources on shutdown."""
    assert_startup_configuration(logger)
    configure_logging()
    configure_tracing("notifications")
    http_client = httpx.AsyncClient(timeout=5, trust_env=False, verify=ssl_context())
    configure_security(application, http_client)
    # Email/push adapters stay unset until their provider decisions are recorded.
    application.state.email_sender = None
    application.state.push_sender = None
    await hub.start()
    processor = (
        asyncio.create_task(run_forever(application.state))
        if os.environ.get("NOTIFICATIONS_PROCESSOR", "on") == "on"
        else None
    )
    try:
        yield
    finally:
        try:
            if processor is not None:
                processor.cancel()
                with contextlib.suppress(asyncio.CancelledError):
                    await processor
            await hub.stop()
            await http_client.aclose()
            await dispose_database()
        finally:
            shutdown_tracing()


app = FastAPI(title="Iris Notifications API", version="1.0.0", lifespan=lifespan)
configure_api(app)
install_agreement_gate_handler(app)
configure_observability(app)
app.include_router(internal_events_router)
app.include_router(personal_data_router)
app.include_router(invitation_emails_router)
app.include_router(account_emails_router)
app.include_router(realtime_router, prefix="/api/v1")
app.include_router(devices_router, prefix="/api/v1")
workload_settings = WorkloadOIDCSettings.from_environment()
app.state.workload_token_verifier = (
    WorkloadOIDCTokenVerifier(workload_settings) if workload_settings is not None else None
)


@app.get("/health/live", tags=["health"])
def liveness() -> dict[str, str]:
    """Report that the service process can respond to requests."""
    return {"status": "ok"}


@app.get("/health/ready", tags=["health"])
async def readiness() -> JSONResponse:
    """Report ready only after the notifications database can respond."""
    if not await database_ready():
        return JSONResponse(status_code=503, content={"status": "not_ready"})
    return JSONResponse(status_code=200, content={"status": "ok"})
