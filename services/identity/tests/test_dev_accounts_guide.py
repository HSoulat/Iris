"""The published guide and ``dev_accounts.py`` must agree (feature 014, T041)."""

import re
from pathlib import Path

import pytest

from identity.dev_accounts import DEV_ACCOUNTS, DevAccount

GUIDE = Path(__file__).resolve().parents[3] / "docs" / "development" / "getting-started.md"


@pytest.fixture(scope="module")
def guide() -> str:
    return GUIDE.read_text(encoding="utf-8")


def _table_rows(guide: str) -> dict[str, list[str]]:
    rows: dict[str, list[str]] = {}
    for line in guide.splitlines():
        if line.startswith("| `") and "@" in line:
            cells = [cell.strip().strip("`") for cell in line.strip("|").split("|")]
            rows[cells[0]] = cells
    return rows


def _section(guide: str, account: DevAccount) -> str:
    match = re.search(rf"### {re.escape(account.email)}\n(.*?)(?=\n### |\n## |\Z)", guide, re.S)
    assert match, f"no second-factor section for {account.email}"
    return match.group(1)


def test_guide_lists_exactly_the_dev_accounts(guide: str) -> None:
    assert set(_table_rows(guide)) == {account.email for account in DEV_ACCOUNTS}


@pytest.mark.parametrize("account", DEV_ACCOUNTS, ids=lambda a: a.key)
def test_table_row_matches(guide: str, account: DevAccount) -> None:
    cells = _table_rows(guide)[account.email]
    assert cells[1] == account.password
    assert cells[2] == account.role
    assert cells[3] == ("yes" if account.staff else "no")


@pytest.mark.parametrize("account", [a for a in DEV_ACCOUNTS if a.staff], ids=lambda a: a.key)
def test_second_factor_section_matches(guide: str, account: DevAccount) -> None:
    section = _section(guide, account)
    assert f"- Base32 secret: `{account.otp_secret_base32}`" in section
    assert f"- URI: `{account.otpauth_uri}`" in section
    codes = re.findall(r"^- `([A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4})`$", section, re.M)
    assert codes == list(account.recovery_codes)
