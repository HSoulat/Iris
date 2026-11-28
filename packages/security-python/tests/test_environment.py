"""IRIS_ENV × IRIS_MFA_OPTIONAL rules, and the obsolete IRIS_TEST_SIGNIN warning (feature 014)."""

import pytest
from iris_security.environment import (
    Environment,
    ForbiddenConfigurationError,
    assert_startup_configuration,
    current_environment,
    mfa_optional_effective,
    mfa_optional_switch_on,
)

UNSET = object()
ENVIRONMENTS = [
    UNSET,
    "",
    "development",
    "test",
    "staging",
    "production",
    "Production",
    "prod",
    "qa",
]
SWITCHES = [UNSET, "true", "TRUE", " true ", "1", "yes", "false"]
EXPECTED_ENV = {
    "development": Environment.DEVELOPMENT,
    "test": Environment.TEST,
    "staging": Environment.STAGING,
    "production": Environment.PRODUCTION,
}
SWITCH_ON = {"true", "TRUE", " true "}


def _set(monkeypatch: pytest.MonkeyPatch, name: str, value: object) -> None:
    if value is UNSET:
        monkeypatch.delenv(name, raising=False)
    else:
        monkeypatch.setenv(name, str(value))


@pytest.mark.parametrize("switch", SWITCHES, ids=repr)
@pytest.mark.parametrize("env", ENVIRONMENTS, ids=repr)
def test_environment_matrix(monkeypatch: pytest.MonkeyPatch, env: object, switch: object) -> None:
    _set(monkeypatch, "IRIS_ENV", env)
    _set(monkeypatch, "IRIS_TEST_SIGNIN", switch)

    expected_env = (
        EXPECTED_ENV.get(env, Environment.UNKNOWN) if isinstance(env, str) else Environment.UNKNOWN
    )
    assert current_environment() is expected_env

    # IRIS_TEST_SIGNIN is obsolete: it never refuses startup any more.
    assert assert_startup_configuration() is None


@pytest.mark.parametrize("switch", SWITCHES, ids=repr)
@pytest.mark.parametrize("env", ENVIRONMENTS, ids=repr)
def test_mfa_optional_matrix(monkeypatch: pytest.MonkeyPatch, env: object, switch: object) -> None:
    _set(monkeypatch, "IRIS_ENV", env)
    _set(monkeypatch, "IRIS_MFA_OPTIONAL", switch)
    monkeypatch.delenv("IRIS_TEST_SIGNIN", raising=False)
    expected_env = (
        EXPECTED_ENV.get(env, Environment.UNKNOWN) if isinstance(env, str) else Environment.UNKNOWN
    )
    expected_switch = switch in SWITCH_ON
    assert mfa_optional_switch_on() is expected_switch
    assert mfa_optional_effective() is (
        expected_switch and expected_env in {Environment.DEVELOPMENT, Environment.TEST}
    )
    if expected_switch and expected_env in {Environment.STAGING, Environment.PRODUCTION}:
        with pytest.raises(ForbiddenConfigurationError) as error:
            assert_startup_configuration()
        assert str(error.value) == (
            f"IRIS_MFA_OPTIONAL=true is forbidden when IRIS_ENV={expected_env.value} "
            "(allowed only in development or test)"
        )
    else:
        assert assert_startup_configuration() is None


def test_mfa_optional_is_read_on_every_call(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("IRIS_ENV", "test")
    monkeypatch.setenv("IRIS_MFA_OPTIONAL", "true")
    assert mfa_optional_effective()
    monkeypatch.setenv("IRIS_MFA_OPTIONAL", "false")
    assert not mfa_optional_effective()


@pytest.mark.parametrize("env", ["development", "staging", "production"])
def test_obsolete_test_signin_only_warns_once(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture, env: str
) -> None:
    monkeypatch.setenv("IRIS_ENV", env)
    monkeypatch.setenv("IRIS_TEST_SIGNIN", "true")
    monkeypatch.delenv("IRIS_MFA_OPTIONAL", raising=False)
    with caplog.at_level("WARNING", logger="iris_security"):
        assert assert_startup_configuration() is None
    warnings = [r for r in caplog.records if r.levelname == "WARNING"]
    assert len(warnings) == 1
    assert "IRIS_TEST_SIGNIN" in warnings[0].getMessage()
    assert "obsolete" in warnings[0].getMessage()


def test_no_warning_when_test_signin_unset(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    monkeypatch.setenv("IRIS_ENV", "production")
    monkeypatch.delenv("IRIS_TEST_SIGNIN", raising=False)
    monkeypatch.delenv("IRIS_MFA_OPTIONAL", raising=False)
    with caplog.at_level("WARNING", logger="iris_security"):
        assert_startup_configuration()
    assert not caplog.records
