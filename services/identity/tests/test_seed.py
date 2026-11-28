import asyncio
from pathlib import Path
from uuid import UUID

import pytest
from alembic import command
from fixtures.owner_seed import owner_seed_values
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from identity.models.accounts import RoleAssignment, User
from identity.seed import require_seed_environment, seed_owner


def test_owner_seed_is_idempotent_and_migration_managed(
    identity_alembic_config,
    identity_database_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("IRIS_ENV", "test")
    command.upgrade(identity_alembic_config, "head")

    async def seed_and_verify() -> None:
        engine = create_async_engine(f"sqlite+aiosqlite:///{identity_database_path}")
        factory = async_sessionmaker(engine, expire_on_commit=False)
        try:
            values = owner_seed_values(UUID("20000000-0000-0000-0000-000000000001"))
            user_id = await seed_owner(**values, session_factory=factory)
            assert await seed_owner(**values, session_factory=factory) == user_id

            async with factory() as session:
                user = await session.get(User, user_id)
                role = await session.scalar(
                    select(RoleAssignment).where(
                        RoleAssignment.user_id == user_id,
                        RoleAssignment.role == "owner",
                        RoleAssignment.status == "active",
                    )
                )
                assert user is not None
                assert user.email == "owner@example.test"
                assert role is not None
                student = await session.scalar(
                    select(RoleAssignment).where(
                        RoleAssignment.user_id == user_id,
                        RoleAssignment.role == "student",
                        RoleAssignment.status == "active",
                    )
                )
                assert student is not None  # T105: the owner is also a customer
        finally:
            await engine.dispose()

    asyncio.run(seed_and_verify())


def test_owner_seed_rejects_unmarked_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("IRIS_ENV", "production")
    with pytest.raises(RuntimeError, match="IRIS_ENV"):
        require_seed_environment()
