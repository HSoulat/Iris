"""HTTP conventions shared by studio API endpoints."""

import logging
import re
from http import HTTPStatus
from uuid import uuid4

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from studio.api.bookings import internal_router as bookings_internal_router
from studio.api.bookings import router as bookings_router
from studio.api.class_admin import internal_router as class_admin_internal_router
from studio.api.class_admin import router as class_admin_router
from studio.api.class_cancellation import router as class_cancellation_router
from studio.api.content_admin import router as content_admin_router
from studio.api.errors import PlanningProblem, validation_members
from studio.api.geocode import router as geocode_router
from studio.api.language_settings import internal_router as language_settings_internal_router
from studio.api.personal_data import internal_router as personal_data_internal_router
from studio.api.public_catalog import router as public_catalog_router
from studio.api.rosters import router as rosters_router
from studio.api.router import router
from studio.api.studio_settings import router as studio_settings_router
from studio.api.teaching import router as teaching_router
from studio.api.waitlist import router as waitlist_router

logger = logging.getLogger(__name__)
_REQUEST_ID_PATTERN = re.compile(r"[A-Za-z0-9._-]{1,128}\Z")


class CorrelationIdMiddleware:
    """Attach a validated request ID to request state and every response."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        headers = dict(scope.get("headers", []))
        supplied = headers.get(b"x-request-id", b"").decode("ascii", errors="ignore")
        request_id = supplied if _REQUEST_ID_PATTERN.fullmatch(supplied) else str(uuid4())
        scope.setdefault("state", {})["request_id"] = request_id
        response_started = False

        async def send_with_request_id(message: Message) -> None:
            nonlocal response_started
            if message["type"] == "http.response.start":
                response_started = True
                response_headers = [
                    (name, value)
                    for name, value in message.get("headers", [])
                    if name.lower() != b"x-request-id"
                ]
                response_headers.append((b"x-request-id", request_id.encode("ascii")))
                message = {**message, "headers": response_headers}
            await send(message)

        try:
            await self.app(scope, receive, send_with_request_id)
        except Exception as exception:
            if response_started:
                raise
            response = await _unhandled_exception_handler(Request(scope, receive), exception)
            await response(scope, receive, send_with_request_id)


def _problem(
    request: Request, status_code: int, detail: str, extra: dict | None = None
) -> JSONResponse:
    try:
        title = HTTPStatus(status_code).phrase
    except ValueError:
        title = "HTTP Error"
    return JSONResponse(
        status_code=status_code,
        media_type="application/problem+json",
        content={
            "type": "about:blank",
            "title": title,
            "status": status_code,
            "detail": detail,
            "instance": request.url.path,
            "requestId": request.state.request_id,
            **(extra or {}),
        },
    )


async def _http_exception_handler(
    request: Request, exception: StarletteHTTPException
) -> JSONResponse:
    detail = exception.detail if isinstance(exception.detail, str) else "Request failed"
    extra = exception.extra() if isinstance(exception, PlanningProblem) else None
    response = _problem(request, exception.status_code, detail, extra)
    if exception.headers:
        response.headers.update(exception.headers)
    return response


async def _validation_exception_handler(
    request: Request, exception: RequestValidationError
) -> JSONResponse:
    # Planning routes name the field and a translatable code (feature 004, research §8).
    extra = validation_members(request.url.path, list(exception.errors()))
    return _problem(request, 422, "Request validation failed", extra)


async def _unhandled_exception_handler(request: Request, exception: Exception) -> JSONResponse:
    logger.exception(
        "Unhandled studio API exception",
        exc_info=exception,
        extra={
            "request_id": request.state.request_id,
            "exception_type": type(exception).__name__,
        },
    )
    return _problem(request, 500, "An unexpected error occurred")


def configure_api(app: FastAPI) -> None:
    """Install problem responses, correlation IDs, and the versioned route boundary."""
    app.add_middleware(CorrelationIdMiddleware)
    app.add_exception_handler(StarletteHTTPException, _http_exception_handler)
    app.add_exception_handler(RequestValidationError, _validation_exception_handler)
    app.include_router(router, prefix="/api/v1")
    app.include_router(public_catalog_router, prefix="/api/v1")
    app.include_router(bookings_router, prefix="/api/v1")
    app.include_router(waitlist_router, prefix="/api/v1")
    for admin_router in (
        content_admin_router,
        geocode_router,
        class_admin_router,
        rosters_router,
        teaching_router,
        class_cancellation_router,
        studio_settings_router,
    ):
        app.include_router(admin_router, prefix="/api/v1")
    # Internal operations are served at the service root, outside the public /api/v1 tree.
    app.include_router(bookings_internal_router)
    app.include_router(class_admin_internal_router)
    app.include_router(personal_data_internal_router)
    app.include_router(language_settings_internal_router)
