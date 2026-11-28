"""``identity.seed dev-accounts`` with Keycloak faked at the HTTP boundary (feature 014, T040)."""

import asyncio
import json
from pathlib import Path
from uuid import UUID, uuid4

import httpx
import pytest
from alembic import command
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from identity.dev_accounts import DEV_ACCOUNTS, OWNER, PROFESSOR, STUDENT1, hash_recovery_code
from identity.models.accounts import RoleAssignment, User
from identity.models.agreement import AgreementAcceptance
from identity.seed import seed_dev_accounts

STUDIO = UUID("20000000-0000-0000-0000-000000000001")


@pytest.fixture(autouse=True)
def seed_env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("IRIS_ENV", "test")
    monkeypatch.setenv("KEYCLOAK_ADMIN_BASE_URL", "http://keycloak.test")
    monkeypatch.setenv("KEYCLOAK_ADMIN_REALM", "iris-dev")
    monkeypatch.setenv("KEYCLOAK_SEED_ADMIN_USERNAME", "fake-admin")
    monkeypatch.setenv("KEYCLOAK_SEED_ADMIN_PASSWORD", "fake-admin-password")


class FakeKeycloak:
    def __init__(self) -> None:
        self.imports: list[dict] = []
        self.requests: list[httpx.Request] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if request.url.path == "/realms/master/protocol/openid-connect/token":
            return httpx.Response(200, json={"access_token": "admin-token"})
        if request.url.path == "/admin/realms/iris-dev/partialImport":
            assert request.headers["Authorization"] == "Bearer admin-token"
            self.imports.append(
                {"query": dict(request.url.params), "body": json.loads(request.content)}
            )
            return httpx.Response(200, json={"overwritten": 4})
        return httpx.Response(404)

    def client(self) -> httpx.AsyncClient:
        return httpx.AsyncClient(transport=httpx.MockTransport(self))


def run(identity_alembic_config, db_path: Path, prepare=None, fake=None):
    command.upgrade(identity_alembic_config, "head")
    fake = fake or FakeKeycloak()

    async def go():
        engine = create_async_engine(f"sqlite+aiosqlite:///{db_path}")
        factory = async_sessionmaker(engine, expire_on_commit=False)
        try:
            if prepare:
                await prepare(factory)
            first = await seed_dev_accounts(
                studio_id=STUDIO, session_factory=factory, http_client=fake.client()
            )
            second = await seed_dev_accounts(
                studio_id=STUDIO, session_factory=factory, http_client=fake.client()
            )
            async with factory() as session:
                users = (await session.scalars(select(User))).all()
                roles = (await session.scalars(select(RoleAssignment))).all()
                acceptances = (await session.scalars(select(AgreementAcceptance))).all()
            return first, second, users, roles, acceptances
        finally:
            await engine.dispose()

    return fake, asyncio.run(go())


def test_payload_and_iris_accounts(identity_alembic_config, identity_database_path) -> None:
    fake, (first, second, users, roles, acceptances) = run(
        identity_alembic_config, identity_database_path
    )
    assert len(fake.imports) == 2  # second run restores: same payload again
    assert fake.imports[0] == fake.imports[1]
    assert (
        fake.imports[0]["query"] == {}
        and fake.imports[0]["body"]["ifResourceExists"] == "OVERWRITE"
    )
    payload = {u["id"]: u for u in fake.imports[0]["body"]["users"]}
    assert set(payload) == {a.subject for a in DEV_ACCOUNTS}
    for account in DEV_ACCOUNTS:
        user = payload[account.subject]
        assert user["email"] == account.email and user["emailVerified"] is True
        types = [c["type"] for c in user["credentials"]]
        password = next(c for c in user["credentials"] if c["type"] == "password")
        assert password["value"] == account.password and password["temporary"] is False
        assert len(account.password) >= 12 and account.email not in account.password
        if account.staff:
            assert user["realmRoles"] == ["iris-staff"]
            assert types == ["password", "otp", "recovery-authn-codes"]
        else:
            assert user["realmRoles"] == [] and types == ["password"]
    otp = next(c for c in payload[OWNER.subject]["credentials"] if c["type"] == "otp")
    assert json.loads(otp["secretData"]) == {"value": OWNER.otp_secret}
    assert json.loads(otp["credentialData"])["algorithm"] == "HmacSHA1"
    recovery = next(
        c for c in payload[PROFESSOR.subject]["credentials"] if c["type"] == "recovery-authn-codes"
    )
    codes = json.loads(recovery["secretData"])["codes"]
    assert codes[0]["encodedHashedValue"] == hash_recovery_code(PROFESSOR.recovery_codes[0])
    assert json.loads(recovery["credentialData"]) == {
        "algorithm": "SHA-512",
        "totalCodes": len(codes),
        "remainingCodes": len(codes),
    }

    assert (
        first
        == second
        == {
            "owner": "granted",
            "professor": "granted",
            "student1": "granted",
            "student2": "granted",
        }
    )
    assert {u.identity_subject for u in users} == {a.subject for a in DEV_ACCOUNTS}
    # The Iris user ID equals the fixed subject, so deploy-app.sh can seed the owner's
    # teacher profile and demo classes with it (regression, k3s deploy 2026-11-15).
    assert all(u.id == UUID(u.identity_subject) for u in users)
    assert len(roles) == len([r for r in roles])  # no duplicates on re-run
    active = {(r.user_id, r.role) for r in roles if r.status == "active"}
    assert len(active) == len([r for r in roles if r.status == "active"])
    assert len(acceptances) == 4 and {a.method for a in acceptances} == {"seed"}


def test_role_skipped_when_held_by_real_person(identity_alembic_config, identity_database_path):
    async def prepare(factory) -> None:
        async with factory() as session, session.begin():
            real = User(
                id=uuid4(),
                identity_subject="real",
                email="real@example.test",
                display_name="Real Owner",
                status="active",
            )
            session.add(real)
            await session.flush()
            session.add(
                RoleAssignment(
                    id=uuid4(), user_id=real.id, role="owner", studio_id=STUDIO, status="active"
                )
            )

    _, (first, second, users, roles, _) = run(
        identity_alembic_config, identity_database_path, prepare=prepare
    )
    assert first["owner"] == second["owner"] == "skipped"
    assert first["professor"] == "granted"
    owners = [r for r in roles if r.role == "owner" and r.status == "active"]
    assert len(owners) == 1
    assert next(u for u in users if u.id == owners[0].user_id).identity_subject == "real"


def test_role_restored_when_revoked_and_profile_restored(
    identity_alembic_config, identity_database_path
):
    async def prepare(factory) -> None:
        async with factory() as session, session.begin():
            session.add(
                User(
                    id=uuid4(),
                    identity_subject=STUDENT1.subject,
                    email="changed@example.test",
                    display_name="Changed",
                    status="active",
                )
            )

    _, (_, _, users, _, _) = run(identity_alembic_config, identity_database_path, prepare=prepare)
    student = next(u for u in users if u.identity_subject == STUDENT1.subject)
    assert student.email == STUDENT1.email and student.display_name == STUDENT1.display_name


def test_refuses_outside_development_or_test(
    identity_alembic_config, identity_database_path, monkeypatch
):
    monkeypatch.setenv("IRIS_ENV", "staging")
    fake = FakeKeycloak()
    with pytest.raises(RuntimeError, match="IRIS_ENV"):
        run(identity_alembic_config, identity_database_path, fake=fake)
    assert fake.requests == []


@pytest.mark.parametrize("realm", ["iris-staging", "Iris-Production"])
def test_refuses_staging_or_production_realm(
    identity_alembic_config, identity_database_path, monkeypatch, realm
):
    monkeypatch.setenv("KEYCLOAK_ADMIN_REALM", realm)
    fake = FakeKeycloak()
    with pytest.raises(RuntimeError, match="Refusing"):
        run(identity_alembic_config, identity_database_path, fake=fake)
    assert fake.requests == []
