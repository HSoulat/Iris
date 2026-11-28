"""Notifications service metrics, tracing, and structured logging."""

from fastapi import FastAPI
from iris_observability.http import install_http_observability
from iris_observability.logging import configure_logging
from iris_observability.tracing import configure_tracing, shutdown_tracing
from iris_security.environment import mfa_optional_effective
from prometheus_client import CollectorRegistry, Counter, Gauge

registry = CollectorRegistry()

# Feature 014: 1 when optional MFA is effective in this process, read at scrape time so
# dashboards show where the relaxation is on.
_mfa_optional_enabled = Gauge(
    "iris_mfa_optional_enabled",
    "Whether optional MFA is effective in this process (1) or not (0).",
    ["service"],
    registry=registry,
)
_mfa_optional_enabled.labels(service="notifications").set_function(
    lambda: float(mfa_optional_effective())
)

# FR-057: the studio's English setting could not be read, so mail was sent in French.
studio_settings_unavailable = Counter(
    "notifications_studio_settings_unavailable",
    "Times the studio language settings could not be read (and French was used).",
    registry=registry,
)


def configure_observability(app: FastAPI) -> None:
    """Install metrics, trace propagation, and the Prometheus scrape route."""
    install_http_observability(app, service_name="notifications", registry=registry)


__all__ = ["configure_logging", "configure_observability", "configure_tracing", "shutdown_tracing"]
