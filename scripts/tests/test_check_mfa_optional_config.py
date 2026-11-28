"""The environment scan blocks optional MFA in staging/production and leftover test sign-in."""

import shutil
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "scripts/check-mfa-optional-config.py"


def _run(env_dir: Path | None = None) -> subprocess.CompletedProcess[str]:
    args = [sys.executable, str(SCRIPT)]
    if env_dir is not None:
        args.append(str(env_dir))
    return subprocess.run(args, capture_output=True, text=True, check=False)


@pytest.fixture
def env_dir(tmp_path: Path) -> Path:
    target = tmp_path / "environments"
    shutil.copytree(ROOT / "infra/environments", target)
    return target


def _append(path: Path, text: str) -> None:
    path.write_text(path.read_text() + text)


def test_committed_environments_pass(env_dir: Path) -> None:
    assert _run().returncode == 0
    assert _run(env_dir).returncode == 0


@pytest.mark.parametrize("name", ["staging.yaml", "production.yaml"])
@pytest.mark.parametrize("value", ["true", '"true"', "True"])
def test_mfa_optional_in_values_fails(env_dir: Path, name: str, value: str) -> None:
    _append(env_dir / name, f"\nconfig:\n  IRIS_MFA_OPTIONAL: {value}\n")
    result = _run(env_dir)
    assert result.returncode == 1
    assert name in result.stderr


def test_mfa_optional_in_development_is_allowed(env_dir: Path) -> None:
    _append(env_dir / "development.yaml", '\n# x\n  IRIS_MFA_OPTIONAL: "true"\n')
    assert _run(env_dir).returncode == 0


def test_mfa_optional_false_in_production_passes(env_dir: Path) -> None:
    _append(env_dir / "production.yaml", '\n  IRIS_MFA_OPTIONAL: "false"\n')
    assert _run(env_dir).returncode == 0


@pytest.mark.parametrize("name", ["staging.yaml", "production.yaml"])
def test_staff_second_factor_optional_fails(env_dir: Path, name: str) -> None:
    _append(env_dir / "keycloak" / name, "\nrealm:\n  staffSecondFactor: optional\n")
    result = _run(env_dir)
    assert result.returncode == 1
    assert name in result.stderr


def test_staff_second_factor_optional_in_development_is_allowed(env_dir: Path) -> None:
    _append(env_dir / "keycloak/development.yaml", "\n  staffSecondFactor: optional\n")
    assert _run(env_dir).returncode == 0


@pytest.mark.parametrize(
    "rel", ["development.yaml", "staging.yaml", "production.yaml", "keycloak/development.yaml"]
)
@pytest.mark.parametrize(
    "line",
    ['  IRIS_TEST_SIGNIN: "false"\n', "# iris_test_signin\n"],
    ids=["key", "comment"],
)
def test_any_test_signin_fails(env_dir: Path, rel: str, line: str) -> None:
    _append(env_dir / rel, line)
    result = _run(env_dir)
    assert result.returncode == 1
    assert Path(rel).name in result.stderr
