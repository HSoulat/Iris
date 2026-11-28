"""Planning rework (feature 004): location list, weekly class series, series proposals.

Free-text class locations become entries of ``studio_locations`` (grouped ignoring case and
extra spaces, named after the most frequent spelling) and classes refer to them by
``location_id``. Pending change proposals that change ``location`` are rewritten to
``locationId`` (feature 004).

Revision ID: 0008_planning_series_locations
Revises: 0007_settlement_policy_override
"""

import json
import re
from collections import Counter
from collections.abc import Sequence
from uuid import UUID, uuid4

import sqlalchemy as sa
from alembic import op

revision: str = "0008_planning_series_locations"
down_revision: str | None = "0007_settlement_policy_override"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_SPACES = re.compile(r"\s+")


def _key(name: str) -> str:
    """Same rule as studio.domain.locations.location_name_key (local: migrations are frozen)."""
    return _SPACES.sub(" ", name).strip().lower()


def _now() -> list[sa.Column]:
    return [
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
    ]


def _uuid(value) -> UUID:
    return value if isinstance(value, UUID) else UUID(str(value))


def upgrade() -> None:
    op.create_table(
        "studio_locations",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("name", sa.String(length=80), nullable=False),
        sa.Column("name_key", sa.String(length=80), nullable=False),
        sa.Column("status", sa.String(length=16), server_default="active", nullable=False),
        sa.Column("position", sa.Integer(), nullable=False),
        *_now(),
        sa.CheckConstraint("length(name) BETWEEN 1 AND 80", name="ck_studio_locations_name"),
        sa.CheckConstraint("status in ('active', 'inactive')", name="ck_studio_locations_status"),
        sa.CheckConstraint("position >= 1", name="ck_studio_locations_position"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("name_key", name="uq_studio_locations_name_key"),
    )
    op.create_table(
        "studio_class_series",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("weekday", sa.Integer(), nullable=False),
        sa.Column("local_start_time", sa.Time(), nullable=False),
        sa.Column("duration_minutes", sa.Integer(), nullable=False),
        sa.Column("timezone", sa.String(length=64), nullable=False),
        sa.Column("class_count", sa.Integer(), nullable=False),
        sa.Column("created_by_user_id", sa.Uuid(), nullable=False),
        sa.Column("idempotency_key", sa.String(length=128), nullable=False),
        sa.Column("split_from_series_id", sa.Uuid(), nullable=True),
        *_now(),
        sa.CheckConstraint("weekday BETWEEN 1 AND 7", name="ck_studio_class_series_weekday"),
        sa.CheckConstraint(
            "duration_minutes BETWEEN 5 AND 720", name="ck_studio_class_series_duration"
        ),
        sa.CheckConstraint("class_count BETWEEN 1 AND 52", name="ck_studio_class_series_count"),
        sa.ForeignKeyConstraint(
            ["split_from_series_id"],
            ["studio_class_series.id"],
            name="fk_studio_class_series_split_from",
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "created_by_user_id", "idempotency_key", name="uq_studio_class_series_idempotency"
        ),
    )

    with op.batch_alter_table("studio_class_sessions") as batch:
        batch.add_column(sa.Column("location_id", sa.Uuid(), nullable=True))
        batch.add_column(sa.Column("series_id", sa.Uuid(), nullable=True))
        batch.add_column(sa.Column("series_position", sa.Integer(), nullable=True))
        batch.add_column(
            sa.Column("series_customized", sa.Boolean(), server_default=sa.false(), nullable=False)
        )

    bind = op.get_bind()
    by_key = _backfill_locations(bind)
    _rewrite_pending_proposals(bind, lambda changes: _location_id(changes, by_key))

    with op.batch_alter_table("studio_class_sessions") as batch:
        batch.drop_column("location")
        batch.create_foreign_key(
            "fk_studio_class_sessions_location", "studio_locations", ["location_id"], ["id"]
        )
        batch.create_foreign_key(
            "fk_studio_class_sessions_series", "studio_class_series", ["series_id"], ["id"]
        )
        batch.create_index(
            "ix_studio_class_sessions_teacher_time", ["teacher_user_id", "starts_at"]
        )
        batch.create_index("ix_studio_class_sessions_location_time", ["location_id", "starts_at"])
        batch.create_unique_constraint(
            "uq_studio_class_sessions_series_position", ["series_id", "series_position"]
        )
        batch.create_check_constraint(
            "ck_studio_class_sessions_series_position",
            "series_id IS NULL OR series_position IS NOT NULL",
        )
    if bind.dialect.name == "postgresql":
        # NOT VALID: enforced for new and changed rows; an older class longer than 12 hours
        # cannot block the upgrade. The domain enforces the same rule (FR-016).
        op.execute(
            "ALTER TABLE studio_class_sessions ADD CONSTRAINT ck_studio_class_sessions_max_length "
            "CHECK (ends_at - starts_at <= interval '12 hours') NOT VALID"
        )

    op.create_table(
        "studio_series_change_proposals",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("series_id", sa.Uuid(), nullable=False),
        sa.Column("from_class_id", sa.Uuid(), nullable=False),
        sa.Column("kind", sa.String(length=16), nullable=False),
        sa.Column("changes", sa.JSON(), nullable=False),
        sa.Column("items", sa.JSON(), nullable=False),
        sa.Column("status", sa.String(length=24), nullable=False),
        sa.Column("proposed_by_user_id", sa.Uuid(), nullable=False),
        sa.Column("confirmed_by_user_id", sa.Uuid(), nullable=True),
        sa.Column("idempotency_key", sa.String(length=128), nullable=True),
        sa.Column("new_series_id", sa.Uuid(), nullable=True),
        *_now(),
        sa.CheckConstraint("kind in ('change', 'cancel')", name="ck_studio_series_proposals_kind"),
        sa.CheckConstraint(
            "status in ('pending_confirmation', 'confirmed', 'rejected')",
            name="ck_studio_series_proposals_status",
        ),
        sa.ForeignKeyConstraint(
            ["series_id"], ["studio_class_series.id"], name="fk_studio_series_proposals_series"
        ),
        sa.ForeignKeyConstraint(
            ["from_class_id"],
            ["studio_class_sessions.id"],
            name="fk_studio_series_proposals_from_class",
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "ix_studio_series_proposals_series",
        "studio_series_change_proposals",
        ["series_id", "status"],
    )


def _backfill_locations(bind) -> dict[str, UUID]:
    """Create one location per distinct non-empty text and link each class to it."""
    rows = bind.execute(
        sa.text(
            "SELECT id, location FROM studio_class_sessions "
            "WHERE location IS NOT NULL ORDER BY starts_at, id"
        )
    ).all()
    spellings: dict[str, Counter[str]] = {}
    first_seen: dict[str, dict[str, int]] = {}
    for index, row in enumerate(rows):
        name = _SPACES.sub(" ", row.location).strip()
        if not name:
            continue
        key = _key(name)
        spellings.setdefault(key, Counter())[name] += 1
        first_seen.setdefault(key, {}).setdefault(name, index)

    def winner(key: str) -> str:
        # Most frequent spelling; ties go to the one used by the earliest class.
        return min(spellings[key], key=lambda name: (-spellings[key][name], first_seen[key][name]))

    names = sorted((winner(key)[:80], key) for key in spellings)
    locations = sa.table(
        "studio_locations",
        sa.column("id", sa.Uuid()),
        sa.column("name", sa.String()),
        sa.column("name_key", sa.String()),
        sa.column("status", sa.String()),
        sa.column("position", sa.Integer()),
    )
    by_key = {key: uuid4() for _, key in names}
    if names:
        op.bulk_insert(
            locations,
            [
                {
                    "id": by_key[key],
                    "name": name,
                    "name_key": key[:80],
                    "status": "active",
                    "position": position,
                }
                for position, (name, key) in enumerate(names, start=1)
            ],
        )
    classes = sa.table(
        "studio_class_sessions", sa.column("id", sa.Uuid()), sa.column("location_id", sa.Uuid())
    )
    for row in rows:
        location_id = by_key.get(_key(row.location)) if row.location.strip() else None
        if location_id is not None:
            bind.execute(
                classes.update()
                .where(classes.c.id == _uuid(row.id))
                .values(location_id=location_id)
            )
    return by_key


def _rewrite_pending_proposals(bind, convert) -> None:
    """Swap ``location`` for ``locationId`` (or back) in proposals awaiting confirmation."""
    proposals = sa.table(
        "studio_class_change_proposals",
        sa.column("id", sa.Uuid()),
        sa.column("changes", sa.JSON()),
        sa.column("status", sa.String()),
    )
    rows = bind.execute(
        sa.select(proposals.c.id, proposals.c.changes).where(
            proposals.c.status == "pending_confirmation"
        )
    ).all()
    for row in rows:
        changes = row.changes if isinstance(row.changes, dict) else json.loads(row.changes)
        rewritten = convert(changes)
        if rewritten is not None:
            bind.execute(
                proposals.update().where(proposals.c.id == row.id).values(changes=rewritten)
            )


def downgrade() -> None:
    bind = op.get_bind()
    op.drop_index("ix_studio_series_proposals_series", "studio_series_change_proposals")
    op.drop_table("studio_series_change_proposals")
    if bind.dialect.name == "postgresql":
        op.execute(
            "ALTER TABLE studio_class_sessions DROP CONSTRAINT ck_studio_class_sessions_max_length"
        )
    with op.batch_alter_table("studio_class_sessions") as batch:
        batch.add_column(
            sa.Column("location", sa.String(length=200), server_default="", nullable=False)
        )
    names = {
        _uuid(row.id): row.name
        for row in bind.execute(sa.text("SELECT id, name FROM studio_locations"))
    }
    classes = sa.table(
        "studio_class_sessions",
        sa.column("id", sa.Uuid()),
        sa.column("location_id", sa.Uuid()),
        sa.column("location", sa.String()),
    )
    for row in bind.execute(
        sa.select(classes.c.id, classes.c.location_id).where(classes.c.location_id.is_not(None))
    ).all():
        bind.execute(
            classes.update()
            .where(classes.c.id == row.id)
            .values(location=names[_uuid(row.location_id)])
        )
    _rewrite_pending_proposals(bind, lambda changes: _location_text(changes, names))
    with op.batch_alter_table("studio_class_sessions") as batch:
        batch.drop_constraint("ck_studio_class_sessions_series_position", type_="check")
        batch.drop_constraint("uq_studio_class_sessions_series_position", type_="unique")
        batch.drop_index("ix_studio_class_sessions_location_time")
        batch.drop_index("ix_studio_class_sessions_teacher_time")
        batch.drop_constraint("fk_studio_class_sessions_series", type_="foreignkey")
        batch.drop_constraint("fk_studio_class_sessions_location", type_="foreignkey")
        batch.drop_column("series_customized")
        batch.drop_column("series_position")
        batch.drop_column("series_id")
        batch.drop_column("location_id")
    op.drop_table("studio_class_series")
    op.drop_table("studio_locations")


def _location_id(changes: dict, by_key: dict[str, UUID]) -> dict | None:
    """``{"location": text}`` → ``{"locationId": uuid | None}``; None when nothing to rewrite."""
    if "location" not in changes:
        return None
    text = changes["location"] or ""
    location_id = by_key.get(_key(text)) if text.strip() else None
    rewritten = {key: value for key, value in changes.items() if key != "location"}
    rewritten["locationId"] = str(location_id) if location_id else None
    return rewritten


def _location_text(changes: dict, names: dict[UUID, str]) -> dict | None:
    """The reverse of :func:`_location_id` for downgrade."""
    if "locationId" not in changes:
        return None
    value = changes["locationId"]
    rewritten = {key: item for key, item in changes.items() if key != "locationId"}
    rewritten["location"] = names.get(_uuid(value), "") if value else ""
    return rewritten
