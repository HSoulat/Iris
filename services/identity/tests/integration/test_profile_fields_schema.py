"""Migration 0009 on both backends: the name-split data step and the address CHECK (T049)."""

import asyncio
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any, TypeVar
from uuid import UUID, uuid4

import pytest
import sqlalchemy as sa
from alembic import command
from alembic.config import Config
from fixtures.identity_api import ALEMBIC_INI, migrated_url
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import create_async_engine

T = TypeVar("T")

USERS = sa.table(
    "identity_users",
    sa.column("id", sa.Uuid),
    sa.column("identity_subject", sa.String),
    sa.column("email", sa.String),
    sa.column("display_name", sa.String),
    sa.column("given_name", sa.String),
    sa.column("family_name", sa.String),
    sa.column("status", sa.String),
    sa.column("profile_version", sa.Integer),
    sa.column("address_line1", sa.String),
    sa.column("address_postcode", sa.String),
    sa.column("address_city", sa.String),
    sa.column("address_country", sa.String),
)

# Same inputs and expectations as tests/test_migrations.py::test_profile_fields_migration.
NAMES = {
    "two": ("Anne Martin", ("Anne", "Martin")),
    "three": ("Jean Pierre Dupont", ("Jean Pierre", "Dupont")),
    "one": ("Madonna", ("Madonna", "")),
    "padded": ("  Ada   Lovelace ", ("Ada", "Lovelace")),
    "hyphen": ("Anne-Sophie D'Arcy", ("Anne-Sophie", "D'Arcy")),
    "accent": ("Zoë", ("Zoë", "")),
    "cjk": ("李", ("李", "")),
    "compound": ("Marie Claire Dupont", ("Marie Claire", "Dupont")),
}
FULL = {
    "address_line1": "1 rue A",
    "address_postcode": "75001",
    "address_city": "Paris",
    "address_country": "FR",
}
EMPTY = dict.fromkeys(FULL)


@pytest.fixture(params=["sqlite", "postgresql"])
def database_url(request, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url(request.param, tmp_path, monkeypatch)


def _run(url: str, work: Callable[[sa.Connection], T]) -> T:
    async def go() -> T:
        engine = create_async_engine(url)
        try:
            async with engine.begin() as connection:
                return await connection.run_sync(work)
        finally:
            await engine.dispose()

    return asyncio.run(go())


def _columns(url: str) -> set[str]:
    return _run(url, lambda c: {col["name"] for col in sa.inspect(c).get_columns("identity_users")})


def test_name_split_data_step_and_downgrade(database_url: str) -> None:
    config = Config(str(ALEMBIC_INI))
    command.downgrade(config, "0008_staff_student_role")
    assert "given_name" not in _columns(database_url)

    ids = {key: uuid4() for key in NAMES}

    def seed(connection: sa.Connection) -> None:
        for key, (name, _) in NAMES.items():
            connection.execute(
                sa.insert(USERS).values(
                    id=ids[key],
                    identity_subject=f"sub-{key}",
                    email=f"{key}@x.test",
                    display_name=name,
                    status="active",
                )
            )

    _run(database_url, seed)
    command.upgrade(config, "head")

    def read(connection: sa.Connection) -> dict[UUID, Any]:
        rows = connection.execute(
            sa.select(
                USERS.c.id,
                USERS.c.given_name,
                USERS.c.family_name,
                USERS.c.profile_version,
                USERS.c.display_name,
            )
        ).all()
        return {row.id: row for row in rows}

    rows = _run(database_url, read)
    for key, (name, pair) in NAMES.items():
        row = rows[ids[key]]
        assert (row.given_name, row.family_name) == pair
        assert row.profile_version == 1
        assert row.display_name == name

    command.downgrade(config, "0008_staff_student_role")
    columns = _columns(database_url)
    assert not {"given_name", "family_name", "address_line1", "profile_version"} & columns
    assert "display_name" in columns


def _insert(url: str, **address: str | None) -> UUID:
    user_id = uuid4()

    def go(connection: sa.Connection) -> None:
        connection.execute(
            sa.insert(USERS).values(
                id=user_id,
                identity_subject=uuid4().hex,
                email=f"{uuid4().hex}@x.test",
                display_name="X",
                given_name="X",
                status="active",
                **(EMPTY | address),
            )
        )

    _run(url, go)
    return user_id


def _update(url: str, user_id: UUID, **address: str | None) -> None:
    _run(url, lambda c: c.execute(sa.update(USERS).where(USERS.c.id == user_id).values(**address)))


def test_address_check_constraint(database_url: str) -> None:
    _insert(database_url)  # no address
    full_id = _insert(database_url, **FULL)  # full address

    for column in FULL:  # any single column set alone is partial
        with pytest.raises(IntegrityError):
            _insert(database_url, **{column: FULL[column]})
    for column in FULL:  # any single column missing from a full address is partial
        with pytest.raises(IntegrityError):
            _insert(database_url, **(FULL | {column: None}))

    with pytest.raises(IntegrityError):  # partial through UPDATE
        _update(database_url, full_id, address_city=None)
    with pytest.raises(IntegrityError):
        _update(database_url, _insert(database_url), address_line1="1 rue A")

    _update(database_url, full_id, **EMPTY)  # clearing the whole address is fine
    _update(database_url, full_id, **FULL)
