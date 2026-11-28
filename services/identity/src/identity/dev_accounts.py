"""The four development accounts (feature 014, R6): the single source for the seed command.

These fixed credentials exist only in development and test realms. ``identity.seed
dev-accounts`` refuses to run anywhere else. The values are published in
``docs/development/getting-started.md``, and a test checks that the guide and this module agree.
"""

import base64
import hashlib
from dataclasses import dataclass
from urllib.parse import quote

OTP_ISSUER = "Iris (development)"
OTP_ALGORITHM = "SHA1"
OTP_DIGITS = 6
OTP_PERIOD = 30


@dataclass(frozen=True, slots=True)
class DevAccount:
    """One development account: Keycloak user and Iris profile."""

    key: str
    subject: str  # fixed Keycloak user ID, also the Iris identity subject
    email: str
    given_name: str
    family_name: str
    role: str  # owner, professor or student
    password: str
    staff: bool = False
    otp_secret: str | None = None  # raw secret; authenticator apps take ``otp_secret_base32``
    recovery_codes: tuple[str, ...] = ()

    @property
    def display_name(self) -> str:
        return f"{self.given_name} {self.family_name}"

    @property
    def otp_secret_base32(self) -> str | None:
        if self.otp_secret is None:
            return None
        return base64.b32encode(self.otp_secret.encode()).decode().rstrip("=")

    @property
    def otpauth_uri(self) -> str | None:
        secret = self.otp_secret_base32
        if secret is None:
            return None
        return otpauth_uri(self.email, secret)


def otpauth_uri(email: str, base32_secret: str) -> str:
    """Build the ``otpauth://`` URI (SHA1, 6 digits, 30 s) for an authenticator app."""
    label = quote(f"{OTP_ISSUER}:{email}", safe="")
    return (
        f"otpauth://totp/{label}?secret={base32_secret}&issuer={quote(OTP_ISSUER)}"
        f"&algorithm={OTP_ALGORITHM}&digits={OTP_DIGITS}&period={OTP_PERIOD}"
    )


def hash_recovery_code(code: str) -> str:
    """Keycloak's stored form: Base64(SHA-512(code)), unsalted, uppercase, without dashes."""
    normalized = code.replace("-", "").upper()
    return base64.b64encode(hashlib.sha512(normalized.encode()).digest()).decode()


OWNER = DevAccount(
    key="owner",
    subject="d0000000-0000-4000-8000-000000000001",
    email="owner@dev.iris.test",
    given_name="Olivia",
    family_name="Owner",
    role="owner",
    password="Iris-Owner-Dev-2026!",
    staff=True,
    otp_secret="IrisDevOwnerOtp26",
    recovery_codes=(
        "K7QM-2XWD-9PLA",
        "R4TZ-8NCV-3HJE",
        "B6YF-5GSU-7KMD",
        "W3XA-9QPL-2RNT",
        "H8CJ-4VZE-6SYB",
        "M2DK-7FTG-5WQA",
        "P9LN-3BXH-8CRU",
        "E5VS-6JYM-4ZKD",
        "T7GA-2WFQ-9NPC",
        "Y4HB-8MXL-3VRJ",
        "A6ZU-5KDE-7TSG",
        "N3FC-9PQW-2LYH",
    ),
)
PROFESSOR = DevAccount(
    key="professor",
    subject="d0000000-0000-4000-8000-000000000002",
    email="professor@dev.iris.test",
    given_name="Paul",
    family_name="Professor",
    role="professor",
    password="Iris-Professor-Dev-2026!",
    staff=True,
    otp_secret="IrisDevProfessorOtp26",
    recovery_codes=(
        "C8RW-3MHZ-6KQD",
        "J5NX-9TLA-2VYF",
        "S2PE-7BGU-4DCM",
        "F9KQ-6YWH-3XRN",
        "V4DL-2ZAJ-8SPT",
        "G7UB-5NCE-9MWK",
        "Q3XY-8HFR-6LDA",
        "Z6TM-4JKV-2BGS",
        "D8AP-7QNC-5YUE",
        "L2WH-9XSF-3RTB",
        "U5JG-6CMD-8KZQ",
        "X9EV-3PYL-7NAH",
    ),
)
STUDENT1 = DevAccount(
    key="student1",
    subject="d0000000-0000-4000-8000-000000000011",
    email="student1@dev.iris.test",
    given_name="Sofia",
    family_name="Student",
    role="student",
    password="Iris-Student1-Dev-2026!",
)
STUDENT2 = DevAccount(
    key="student2",
    subject="d0000000-0000-4000-8000-000000000012",
    email="student2@dev.iris.test",
    given_name="Samuel",
    family_name="Student",
    role="student",
    password="Iris-Student2-Dev-2026!",
)

DEV_ACCOUNTS: tuple[DevAccount, ...] = (OWNER, PROFESSOR, STUDENT1, STUDENT2)
DEV_SUBJECTS = frozenset(account.subject for account in DEV_ACCOUNTS)
