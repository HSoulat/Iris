"""Deployment environment and the development/test switches (features 003 and 014).

Values are read from the process environment on every call so tests can change them.
"""

import logging
import os
from enum import StrEnum


class Environment(StrEnum):
    """Deployment identity from ``IRIS_ENV``; anything unrecognised is ``unknown``."""

    DEVELOPMENT = "development"
    TEST = "test"
    STAGING = "staging"
    PRODUCTION = "production"
    UNKNOWN = "unknown"


_KNOWN = {member.value: member for member in Environment if member is not Environment.UNKNOWN}
_OPTIONAL_ALLOWED = {Environment.DEVELOPMENT, Environment.TEST}
_OPTIONAL_FORBIDDEN = {Environment.STAGING, Environment.PRODUCTION}


class ForbiddenConfigurationError(RuntimeError):
    """The process is configured to enable test sign-in where it must never run."""


def current_environment() -> Environment:
    """Return the exact, case-sensitive ``IRIS_ENV`` value or ``unknown``."""
    return _KNOWN.get(os.environ.get("IRIS_ENV", ""), Environment.UNKNOWN)


def mfa_optional_switch_on() -> bool:
    """True only when ``IRIS_MFA_OPTIONAL``, stripped and lower-cased, equals ``true``."""
    return os.environ.get("IRIS_MFA_OPTIONAL", "").strip().lower() == "true"


def mfa_optional_effective() -> bool:
    """The second factor is optional: switch on and environment development or test."""
    return mfa_optional_switch_on() and current_environment() in _OPTIONAL_ALLOWED


def assert_startup_configuration(logger: logging.Logger | None = None) -> None:
    """Refuse to start when ``IRIS_MFA_OPTIONAL`` is on in staging or production.

    Call it first in every service, worker, and job entry point; the refusal is logged at
    CRITICAL on ``logger`` so the startup report names the forbidden setting. The obsolete
    ``IRIS_TEST_SIGNIN`` only produces one warning and has no other effect.
    """
    log = logger or logging.getLogger("iris_security")
    environment = current_environment()
    if mfa_optional_switch_on() and environment in _OPTIONAL_FORBIDDEN:
        error = ForbiddenConfigurationError(
            f"IRIS_MFA_OPTIONAL=true is forbidden when IRIS_ENV={environment.value} "
            "(allowed only in development or test)"
        )
        log.critical(str(error))
        raise error
    if "IRIS_TEST_SIGNIN" in os.environ:
        log.warning("IRIS_TEST_SIGNIN is obsolete and ignored; remove it from the configuration")
