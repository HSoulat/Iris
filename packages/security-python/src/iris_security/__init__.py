"""Shared security interfaces for independently deployed Iris services."""

from iris_security.environment import (
    Environment,
    ForbiddenConfigurationError,
    assert_startup_configuration,
    current_environment,
)

__all__ = [
    "Environment",
    "ForbiddenConfigurationError",
    "assert_startup_configuration",
    "current_environment",
]
