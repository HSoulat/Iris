"""ASGI metrics and W3C trace-context propagation."""

import re
from collections.abc import MutableMapping
from time import perf_counter

from opentelemetry import propagate, trace
from opentelemetry.trace import SpanKind, Status, StatusCode
from prometheus_client import (
    CONTENT_TYPE_LATEST,
    CollectorRegistry,
    Counter,
    Histogram,
    generate_latest,
)
from starlette.requests import Request
from starlette.responses import Response
from starlette.types import ASGIApp, Message, Receive, Scope, Send

_REQUEST_ID_PATTERN = re.compile(r"[A-Za-z0-9._-]{1,128}\Z")


class HTTPObservabilityMiddleware:
    """Record low-cardinality request metrics and server spans."""

    def __init__(self, app: ASGIApp, *, service_name: str, registry: CollectorRegistry) -> None:
        self.app = app
        self.service_name = service_name
        self.tracer = trace.get_tracer(service_name)
        self.requests = Counter(
            "iris_http_requests_total",
            "Total HTTP requests handled by an Iris service",
            ("service", "method", "route", "status"),
            registry=registry,
        )
        self.duration = Histogram(
            "iris_http_request_duration_seconds",
            "HTTP request duration in seconds",
            ("service", "method", "route"),
            registry=registry,
        )

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        carrier = {
            name.decode("ascii").lower(): value.decode("ascii", errors="ignore")
            for name, value in scope.get("headers", [])
            if name.lower() in {b"traceparent", b"tracestate"}
        }
        parent_context = propagate.extract(carrier)
        started_at = perf_counter()
        status_code = 500
        request_method = scope["method"]

        async def observe_response(message: Message) -> None:
            nonlocal status_code
            if message["type"] == "http.response.start":
                status_code = message["status"]
            await send(message)

        with self.tracer.start_as_current_span(
            "http.server",
            context=parent_context,
            kind=SpanKind.SERVER,
            attributes={
                "http.request.method": request_method,
                "server.address": self.service_name,
            },
        ) as span:
            try:
                await self.app(scope, receive, observe_response)
            except Exception:
                span.set_status(Status(StatusCode.ERROR))
                raise
            finally:
                route = scope.get("route")
                route_template = getattr(route, "path", "unmatched")
                elapsed = perf_counter() - started_at
                self.requests.labels(
                    self.service_name,
                    request_method,
                    route_template,
                    str(status_code),
                ).inc()
                self.duration.labels(self.service_name, request_method, route_template).observe(
                    elapsed
                )
                span.set_attribute("http.response.status_code", status_code)
                span.set_attribute("http.route", route_template)


def metrics_response(registry: CollectorRegistry) -> Response:
    """Render the service-local Prometheus registry."""
    return Response(generate_latest(registry), media_type=CONTENT_TYPE_LATEST)


def request_context_headers(request_id: str) -> dict[str, str]:
    """Build outbound request headers carrying the validated request and trace IDs."""
    if not _REQUEST_ID_PATTERN.fullmatch(request_id):
        raise ValueError("Request ID contains unsupported characters")
    headers: MutableMapping[str, str] = {"X-Request-ID": request_id}
    propagate.inject(headers)
    return dict(headers)


def install_http_observability(
    app: object, *, service_name: str, registry: CollectorRegistry
) -> None:
    """Install request metrics and a schema-hidden Prometheus endpoint."""
    from fastapi import FastAPI

    if not isinstance(app, FastAPI):
        raise TypeError("HTTP observability requires a FastAPI application")

    async def metrics(_: Request) -> Response:
        return metrics_response(registry)

    app.add_middleware(
        HTTPObservabilityMiddleware,
        service_name=service_name,
        registry=registry,
    )
    app.add_route("/metrics", metrics, methods=["GET"], include_in_schema=False)
