"""Commerce service metrics, tracing, and structured logging."""

from fastapi import FastAPI
from iris_observability.http import install_http_observability
from iris_observability.logging import configure_logging
from iris_observability.tracing import configure_tracing, shutdown_tracing
from iris_security.environment import mfa_optional_effective
from prometheus_client import CollectorRegistry, Counter, Gauge

registry = CollectorRegistry()

# Feature 014: 1 when optional MFA is in effect in this process, read at scrape time so
# dashboards show where MFA is not enforced.
_mfa_optional_enabled = Gauge(
    "iris_mfa_optional_enabled",
    "Whether optional MFA is in effect (1) or MFA is enforced (0).",
    ["service"],
    registry=registry,
)
_mfa_optional_enabled.labels(service="commerce").set_function(
    lambda: float(mfa_optional_effective())
)

# FR-055, FR-058: owner refund support actions by kind (refund_retry, partial_refund) and
# outcome (done, rejected, audit_unavailable). Never labelled by user, payment, or reason.
support_actions = Counter(
    "iris_commerce_support_actions_total",
    "Owner refund support actions by kind and outcome.",
    ["kind", "outcome"],
    registry=registry,
)

# FR-031 to FR-034: finance reports generated and sent, by format (csv, pdf).
report_generations = Counter(
    "iris_commerce_report_generations_total",
    "Finance reports generated, by format.",
    ["format"],
    registry=registry,
)

# FR-051: owner voucher changes by action (create, deactivate, delete) and outcome (done, rejected).
# The name follows the contract (rbac-internal-audit.md), without the iris_commerce_ prefix.
# Never labelled by voucher or code.
voucher_changes = Counter(
    "commerce_voucher_changes_total",
    "Owner voucher creations and deactivations by action and outcome.",
    ["action", "outcome"],
    registry=registry,
)


def configure_observability(app: FastAPI) -> None:
    """Install metrics, trace propagation, and the Prometheus scrape route."""
    install_http_observability(app, service_name="commerce", registry=registry)


__all__ = [
    "configure_logging",
    "configure_observability",
    "configure_tracing",
    "report_generations",
    "shutdown_tracing",
    "support_actions",
    "voucher_changes",
]
