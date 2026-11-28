#!/usr/bin/env python3
"""Fail when optional MFA or the retired test sign-in switch leaks into committed config.

Checks, under infra/environments/ (feature 014 FR-015):
- staging.yaml and production.yaml must not set IRIS_MFA_OPTIONAL to true;
- keycloak/staging.yaml and keycloak/production.yaml must not set staffSecondFactor: optional;
- no file may mention IRIS_TEST_SIGNIN any more.

Usage: python scripts/check-mfa-optional-config.py [environments-dir]
"""

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MFA_OPTIONAL = re.compile(r"^\s*IRIS_MFA_OPTIONAL\s*:\s*[\"']?true[\"']?\s*(#.*)?$", re.I | re.M)
STAFF_OPTIONAL = re.compile(
    r"^\s*staffSecondFactor\s*:\s*[\"']?optional[\"']?\s*(#.*)?$", re.I | re.M
)


def main(argv: list[str]) -> int:
    base = Path(argv[0]) if argv else ROOT / "infra/environments"
    problems: list[str] = []
    for path in sorted(base.rglob("*.yaml")):
        text = path.read_text(encoding="utf-8")
        rel = path.relative_to(base)
        production_like = path.stem in ("staging", "production")
        if "iris_test_signin" in text.lower():
            problems.append(f"{path}: IRIS_TEST_SIGNIN is retired and must not appear")
        if production_like and rel.parent == Path(".") and MFA_OPTIONAL.search(text):
            problems.append(f"{path}: IRIS_MFA_OPTIONAL=true is forbidden here")
        if production_like and rel.parent == Path("keycloak") and STAFF_OPTIONAL.search(text):
            problems.append(f"{path}: realm.staffSecondFactor must not be optional here")
    for problem in problems:
        print(problem, file=sys.stderr)
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
