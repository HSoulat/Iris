"""Identity service metrics, tracing, and structured logging."""

from fastapi import FastAPI
from iris_observability.http import install_http_observability
from iris_observability.logging import configure_logging
from iris_observability.tracing import configure_tracing, shutdown_tracing
from iris_security.environment import mfa_optional_effective
from prometheus_client import CollectorRegistry, Counter, Gauge

registry = CollectorRegistry()

# Feature 014: 1 when the MFA-optional dev-account mode is effective in this process, read at
# scrape time so dashboards show where it is on.
_mfa_optional_enabled = Gauge(
    "iris_mfa_optional_enabled",
    "Whether the MFA-optional dev-account mode is effective (1) or not (0).",
    ["service"],
    registry=registry,
)
_mfa_optional_enabled.labels(service="identity").set_function(
    lambda: float(mfa_optional_effective())
)

# Account deletion steps (FR-060, research §16): `step` is commerce, studio, notifications, or
# profile; `outcome` is done, deferred, retry, or stalled. Never labelled by user.
account_deletion_steps = Counter(
    "iris_account_deletion_steps_total",
    "Account deletion steps by service and outcome.",
    ["step", "outcome"],
    registry=registry,
)

# FR-059: personal data exports by format (json, pdf) and outcome (delivered, rate_limited,
# unavailable). Never labelled by user.
data_exports = Counter(
    "iris_data_exports_total",
    "Personal data exports by format and outcome.",
    ["format", "outcome"],
    registry=registry,
)

# Feature 014: web sign-in outcomes. `mode` is sign-in or reauthenticate; `outcome` is
# succeeded or the stable problem code of the failure. Never labelled by user.
web_sign_in_outcomes = Counter(
    "iris_web_sign_in_total",
    "Web sign-in callbacks by mode and outcome.",
    ["mode", "outcome"],
    registry=registry,
)

# Feature 014 (R7): sign-outs where the identity provider session could not be ended.
provider_sign_out_failures = Counter(
    "iris_provider_sign_out_failures_total",
    "Web sign-outs that could not end the identity provider session.",
    registry=registry,
)


def configure_observability(app: FastAPI) -> None:
    """Install metrics, trace propagation, and the Prometheus scrape route."""
    install_http_observability(app, service_name="identity", registry=registry)


__all__ = [
    "configure_logging",
    "configure_observability",
    "configure_tracing",
    "data_exports",
    "provider_sign_out_failures",
    "shutdown_tracing",
    "web_sign_in_outcomes",
]
