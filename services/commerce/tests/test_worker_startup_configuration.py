"""Feature 014: the worker refuses IRIS_MFA_OPTIONAL in production."""

import asyncio

import pytest
from iris_security.environment import ForbiddenConfigurationError

import commerce.worker as worker


def test_worker_refuses_forbidden_configuration(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("IRIS_ENV", "production")
    monkeypatch.setenv("IRIS_MFA_OPTIONAL", "true")

    def must_not_run(*args, **kwargs):
        raise AssertionError("run_once must not be called")

    def logging_stub() -> None:
        raise AssertionError("guard must run first")

    monkeypatch.setattr(worker, "run_once", must_not_run)
    monkeypatch.setattr(worker, "configure_logging", logging_stub)
    with pytest.raises(ForbiddenConfigurationError):
        asyncio.run(worker.main())
