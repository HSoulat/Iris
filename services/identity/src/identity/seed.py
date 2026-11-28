"""Non-production command for the first Iris owner.

python -m identity.seed [owner] --identity-subject … --email … --display-name … --studio-id …
python -m identity.seed dev-accounts --studio-id …   (feature 014: Keycloak and Iris dev accounts)
"""

import argparse
import asyncio
import json
import os
import sys
from datetime import UTC, datetime
from typing import Any
from urllib.parse import quote
from uuid import UUID, uuid4

import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from identity import db
from identity.dev_accounts import DEV_ACCOUNTS, DevAccount, hash_recovery_code
from identity.domain import agreement
from identity.models.accounts import RoleAssignment, User
from identity.models.agreement import AgreementAcceptance

_ALLOWED_SEED_ENVIRONMENTS = frozenset({"development", "test"})


def require_seed_environment() -> None:
    """Permit owner seeding only in explicitly marked development/test environments."""
    environment = os.environ.get("IRIS_ENV")
    if environment not in _ALLOWED_SEED_ENVIRONMENTS:
        raise RuntimeError("Owner seeding requires IRIS_ENV=development or IRIS_ENV=test")


async def seed_owner(
    *,
    identity_subject: str,
    email: str,
    display_name: str,
    studio_id: UUID,
    session_factory: async_sessionmaker[AsyncSession] | None = None,
) -> UUID:
    """Create or verify an initial owner without resetting account or role state."""
    require_seed_environment()
    subject = identity_subject.strip()
    normalized_email = email.strip().lower()
    name = display_name.strip()
    if not subject or len(subject) > 255:
        raise ValueError("Identity subject must be present and at most 255 characters")
    if "@" not in normalized_email or len(normalized_email) > 320:
        raise ValueError("Owner email must be valid and at most 320 characters")
    if not name or len(name) > 160:
        raise ValueError("Owner display name must be present and at most 160 characters")

    factory = session_factory or db.session_factory
    if factory is None:
        raise RuntimeError("IDENTITY_DATABASE_URL must be configured")

    async with factory() as session:
        async with session.begin():
            existing = await session.scalar(select(User).where(User.identity_subject == subject))
            if existing is not None:
                active_owner = await session.scalar(
                    select(RoleAssignment).where(
                        RoleAssignment.user_id == existing.id,
                        RoleAssignment.role == "owner",
                        RoleAssignment.studio_id == studio_id,
                        RoleAssignment.status == "active",
                    )
                )
                if (
                    existing.status != "active"
                    or existing.email != normalized_email
                    or active_owner is None
                ):
                    raise RuntimeError("Existing identity does not match the requested owner seed")
                return existing.id

            user_id = uuid4()
            session.add(
                User(
                    id=user_id,
                    identity_subject=subject,
                    email=normalized_email,
                    display_name=name,
                    status="active",
                )
            )
            session.add(
                RoleAssignment(
                    id=uuid4(),
                    user_id=user_id,
                    role="owner",
                    studio_id=studio_id,
                    status="active",
                )
            )
            session.add(  # The owner is also a customer (T105).
                RoleAssignment(
                    id=uuid4(),
                    user_id=user_id,
                    role="student",
                    studio_id=studio_id,
                    status="active",
                )
            )
            return user_id


def keycloak_user_payload(account: DevAccount) -> dict[str, Any]:
    """The partialImport user: password, OTP and recovery codes in one payload (S2: OVERWRITE
    replaces all of a user's credentials)."""
    credentials: list[dict[str, Any]] = [
        {"type": "password", "value": account.password, "temporary": False}
    ]
    if account.otp_secret is not None:
        credentials.append(
            {
                "type": "otp",
                "userLabel": "Development authenticator",
                "secretData": json.dumps({"value": account.otp_secret}),
                "credentialData": json.dumps(
                    {"subType": "totp", "digits": 6, "period": 30, "algorithm": "HmacSHA1"}
                ),
            }
        )
    if account.recovery_codes:
        total = len(account.recovery_codes)
        codes = [
            {"number": number, "encodedHashedValue": hash_recovery_code(code)}
            for number, code in enumerate(account.recovery_codes, start=1)
        ]
        credentials.append(
            {
                "type": "recovery-authn-codes",
                "userLabel": "Recovery codes",
                "secretData": json.dumps({"codes": codes}),
                "credentialData": json.dumps(
                    {"algorithm": "SHA-512", "totalCodes": total, "remainingCodes": total}
                ),
            }
        )
    return {
        "id": account.subject,
        "username": account.email,
        "email": account.email,
        "emailVerified": True,
        "enabled": True,
        "firstName": account.given_name,
        "lastName": account.family_name,
        "requiredActions": [],
        "realmRoles": ["iris-staff"] if account.staff else [],
        "credentials": credentials,
    }


def require_dev_realm(realm: str) -> None:
    """Refuse a realm whose name suggests staging or production (FR-019)."""
    lowered = realm.lower()
    if "staging" in lowered or "production" in lowered:
        raise RuntimeError(f"Refusing to seed development accounts into realm {realm!r}")


async def import_keycloak_accounts(
    http: httpx.AsyncClient, *, base_url: str, realm: str, admin_username: str, admin_password: str
) -> None:
    """Import the four users into Keycloak with a realm-admin token (master realm)."""
    root = base_url.rstrip("/")
    token_response = await http.post(
        f"{root}/realms/master/protocol/openid-connect/token",
        data={
            "grant_type": "password",
            "client_id": "admin-cli",
            "username": admin_username,
            "password": admin_password,
        },
    )
    token_response.raise_for_status()
    token = token_response.json()["access_token"]
    response = await http.post(
        f"{root}/admin/realms/{quote(realm, safe='')}/partialImport",
        json={
            "ifResourceExists": "OVERWRITE",
            "users": [keycloak_user_payload(account) for account in DEV_ACCOUNTS],
        },
        headers={"Authorization": f"Bearer {token}"},
    )
    response.raise_for_status()


async def _grant_role(
    session: AsyncSession, user: User, role: str, studio_id: UUID, dev_user_ids: dict[UUID, str]
) -> str:
    """Grant owner/professor if vacant or held by a development account, else ``skipped``."""
    holder = await session.scalar(
        select(RoleAssignment).where(
            RoleAssignment.studio_id == studio_id,
            RoleAssignment.role == role,
            RoleAssignment.status == "active",
        )
    )
    if holder is not None and holder.user_id == user.id:
        return "granted"
    if holder is not None:
        if holder.user_id not in dev_user_ids:
            return "skipped"
        holder.status = "revoked"
        holder.revoked_at = datetime.now(UTC)
        await session.flush()
    session.add(
        RoleAssignment(id=uuid4(), user_id=user.id, role=role, studio_id=studio_id, status="active")
    )
    await session.flush()
    return "granted"


async def _ensure_student(session: AsyncSession, user: User, studio_id: UUID) -> None:
    existing = await session.scalar(
        select(RoleAssignment).where(
            RoleAssignment.user_id == user.id,
            RoleAssignment.role == "student",
            RoleAssignment.studio_id == studio_id,
            RoleAssignment.status == "active",
        )
    )
    if existing is None:
        session.add(
            RoleAssignment(
                id=uuid4(), user_id=user.id, role="student", studio_id=studio_id, status="active"
            )
        )


async def seed_iris_accounts(
    session_factory: async_sessionmaker[AsyncSession], studio_id: UUID
) -> dict[str, str]:
    """Upsert the Iris accounts by subject; return ``{key: granted|skipped}`` per account."""
    results: dict[str, str] = {}
    async with session_factory() as session:
        async with session.begin():
            users: dict[str, User] = {}
            for account in DEV_ACCOUNTS:
                user = await session.scalar(
                    select(User).where(User.identity_subject == account.subject)
                )
                if user is None:
                    user = User(
                        id=UUID(account.subject),  # deploy-app.sh seeds the owner by this ID
                        identity_subject=account.subject,
                        email=account.email,
                        display_name=account.display_name,
                        given_name=account.given_name,
                        family_name=account.family_name,
                        status="active",
                    )
                    session.add(user)
                else:
                    user.email = account.email
                    user.display_name = account.display_name
                    user.given_name = account.given_name
                    user.family_name = account.family_name
                    user.status = "active"
                users[account.key] = user
            await session.flush()
            dev_user_ids = {user.id: key for key, user in users.items()}
            latest = await agreement.latest_published(session)
            for account in DEV_ACCOUNTS:
                user = users[account.key]
                await _ensure_student(session, user, studio_id)
                if account.role in ("owner", "professor"):
                    results[account.key] = await _grant_role(
                        session, user, account.role, studio_id, dev_user_ids
                    )
                else:
                    results[account.key] = "granted"
                if latest is not None:
                    accepted = await session.get(AgreementAcceptance, (user.id, latest.version))
                    if accepted is None:
                        session.add(
                            AgreementAcceptance(
                                user_id=user.id,
                                agreement_version=latest.version,
                                accepted_at=datetime.now(UTC),
                                method="seed",
                            )
                        )
    return results


async def seed_dev_accounts(
    *,
    studio_id: UUID,
    session_factory: async_sessionmaker[AsyncSession] | None = None,
    http_client: httpx.AsyncClient | None = None,
) -> dict[str, str]:
    """Seed the four development accounts in Keycloak and Iris (feature 014, R6)."""
    require_seed_environment()
    realm = os.environ.get("KEYCLOAK_ADMIN_REALM", "")
    base_url = os.environ.get("KEYCLOAK_ADMIN_BASE_URL", "")
    admin_username = os.environ.get("KEYCLOAK_SEED_ADMIN_USERNAME", "")
    admin_password = os.environ.get("KEYCLOAK_SEED_ADMIN_PASSWORD", "")
    if not (realm and base_url and admin_username and admin_password):
        raise RuntimeError(
            "KEYCLOAK_ADMIN_BASE_URL, KEYCLOAK_ADMIN_REALM, KEYCLOAK_SEED_ADMIN_USERNAME and "
            "KEYCLOAK_SEED_ADMIN_PASSWORD must be configured"
        )
    require_dev_realm(realm)
    factory = session_factory or db.session_factory
    if factory is None:
        raise RuntimeError("IDENTITY_DATABASE_URL must be configured")
    owns_client = http_client is None
    http = http_client or httpx.AsyncClient(timeout=30.0)
    try:
        await import_keycloak_accounts(
            http,
            base_url=base_url,
            realm=realm,
            admin_username=admin_username,
            admin_password=admin_password,
        )
    finally:
        if owns_client:
            await http.aclose()
    return await seed_iris_accounts(factory, studio_id)


def _dev_accounts_main(argv: list[str]) -> None:
    parser = argparse.ArgumentParser(prog="identity.seed dev-accounts")
    parser.add_argument("--studio-id", type=UUID, required=True)
    args = parser.parse_args(argv)
    results = asyncio.run(seed_dev_accounts(studio_id=args.studio_id))
    for key, result in results.items():
        print(f"{key}: {result}")


def main(argv: list[str] | None = None) -> None:
    """Run a non-production seed command; with no subcommand, seed the initial owner."""
    args_list = list(sys.argv[1:] if argv is None else argv)
    if args_list[:1] == ["dev-accounts"]:
        _dev_accounts_main(args_list[1:])
        return
    if args_list[:1] == ["owner"]:
        args_list = args_list[1:]
    _owner_main(args_list)


def _owner_main(argv: list[str]) -> None:
    """Run the explicitly non-production initial-owner seed command."""
    parser = argparse.ArgumentParser(prog="identity.seed owner")
    parser.add_argument("--identity-subject", required=True)
    parser.add_argument("--email", required=True)
    parser.add_argument("--display-name", required=True)
    parser.add_argument("--studio-id", type=UUID, required=True)
    args = parser.parse_args(argv)
    user_id = asyncio.run(
        seed_owner(
            identity_subject=args.identity_subject,
            email=args.email,
            display_name=args.display_name,
            studio_id=args.studio_id,
        )
    )
    print(user_id)


if __name__ == "__main__":
    main()
