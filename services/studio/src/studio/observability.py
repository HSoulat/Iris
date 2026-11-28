"""Studio service metrics, tracing, and structured logging."""

from fastapi import FastAPI
from iris_observability.http import install_http_observability
from iris_observability.logging import configure_logging
from iris_observability.tracing import configure_tracing, shutdown_tracing
from iris_security.environment import mfa_optional_effective
from prometheus_client import CollectorRegistry, Counter, Gauge

registry = CollectorRegistry()

# Feature 014: 1 when optional MFA is in effect in this process (development or test with
# IRIS_MFA_OPTIONAL on), read at scrape time so dashboards show where the bypass is on.
_mfa_optional_enabled = Gauge(
    "iris_mfa_optional_enabled",
    "Whether optional second-factor sign-in is in effect (1) or not (0).",
    ["service"],
    registry=registry,
)
_mfa_optional_enabled.labels(service="studio").set_function(lambda: float(mfa_optional_effective()))

# FR-030: refused studio image uploads by reason (too_large, type, dimensions, alt_text).
# The reason is the only label, so no personal data reaches the metrics.
media_rejections = Counter(
    "iris_studio_media_rejections_total",
    "Studio image uploads refused, by reason.",
    ["reason"],
    registry=registry,
)

# FR-055 to FR-058: owner support actions by kind (pass_restoration_retry, booking_cancel,
# waitlist_move, waitlist_offer) and outcome (done, rejected, audit_unavailable). Never
# labelled by user, booking, or reason.
support_actions = Counter(
    "iris_studio_support_actions_total",
    "Owner support actions by kind and outcome.",
    ["kind", "outcome"],
    registry=registry,
)

# FR-011 to FR-016c: attendance saves by outcome (ok, window_closed, denied, invalid,
# conflict, no_version) and role (owner, professor). Never labelled by user, class, or booking.
attendance_saves = Counter(
    "iris_studio_attendance_saves_total",
    "Attendance save requests by outcome and role.",
    ["outcome", "role"],
    registry=registry,
)

# FR-080: boot fragment requests by outcome (ok, error). Never labelled by studio data.
boot_fragment_requests = Counter(
    "iris_studio_boot_fragment_requests_total",
    "Appearance boot fragment requests by outcome.",
    ["outcome"],
    registry=registry,
)

# FR-051: owner attendance saves after the professor window closed. No labels.
attendance_owner_overrides = Counter(
    "iris_studio_attendance_owner_overrides_total",
    "Owner attendance saves made after the professor window closed.",
    registry=registry,
)

# FR-060 to FR-062: location deletions by outcome (deleted, in_use, denied). No location labels.
location_deletions = Counter(
    "iris_studio_location_deletions_total",
    "Location delete requests by outcome.",
    ["outcome"],
    registry=registry,
)

# FR-027c/FR-030: every studio image upload by outcome (accepted, rejected) and reason (none,
# too_large, type, dimensions, alt_text). Additive to the rejection counter above.
media_uploads = Counter(
    "iris_studio_media_uploads_total",
    "Studio image uploads by outcome and rejection reason.",
    ["outcome", "reason"],
    registry=registry,
)

# FR-027d: owner image deletions by outcome (deleted, in_use, denied). No media labels.
media_deletions = Counter(
    "iris_studio_media_deletions_total",
    "Studio image delete requests by outcome.",
    ["outcome"],
    registry=registry,
)

# FR-029: saves refused because the item changed in the meantime, by kind (page, news,
# appearance, presentation, teacher_bio). No item identifiers as labels.
content_save_conflicts = Counter(
    "iris_studio_content_save_conflicts_total",
    "Content saves refused with a stale If-Match, by kind.",
    ["kind"],
    registry=registry,
)

# FR-011: "My class" lookups by outcome (in_progress, starting_soon, just_ended, next, none,
# refused). The outcome is the only label: never the class, the professor, or any user data.
my_class_picks = Counter(
    "iris_studio_my_class_picks_total",
    "Professor My class lookups by outcome.",
    ["outcome"],
    registry=registry,
)


def configure_observability(app: FastAPI) -> None:
    """Install metrics, trace propagation, and the Prometheus scrape route."""
    install_http_observability(app, service_name="studio", registry=registry)


__all__ = [
    "content_save_conflicts",
    "attendance_owner_overrides",
    "attendance_saves",
    "configure_logging",
    "configure_observability",
    "configure_tracing",
    "location_deletions",
    "media_deletions",
    "media_rejections",
    "media_uploads",
    "my_class_picks",
    "shutdown_tracing",
    "support_actions",
]
