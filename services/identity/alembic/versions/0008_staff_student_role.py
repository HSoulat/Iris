"""Every owner and professor account also holds the student role (feature 010, T105).

Staff can then buy a card and book through the unchanged student paths. Existing staff
without an active ``student`` role get one. The added rows carry an ID derived from the
user (UUIDv5), so the downgrade removes exactly those rows and keeps any student role the
person held before.

Revision ID: 0008_staff_student_role
Revises: 0007_admin_list_indexes
"""

from collections.abc import Sequence
from uuid import NAMESPACE_URL, UUID, uuid5

import sqlalchemy as sa
from alembic import op

revision: str = "0008_staff_student_role"
down_revision: str | None = "0007_admin_list_indexes"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_ASSIGNMENTS = sa.table(
    "identity_role_assignments",
    sa.column("id", sa.Uuid),
    sa.column("user_id", sa.Uuid),
    sa.column("role", sa.String),
    sa.column("studio_id", sa.Uuid),
    sa.column("status", sa.String),
)


def _migration_row_id(user_id: UUID, studio_id: UUID) -> UUID:
    return uuid5(NAMESPACE_URL, f"iris:identity:0008_staff_student_role:{user_id}:{studio_id}")


def upgrade() -> None:
    connection = op.get_bind()
    staff = connection.execute(
        sa.select(_ASSIGNMENTS.c.user_id, _ASSIGNMENTS.c.studio_id)
        .where(_ASSIGNMENTS.c.role.in_(("owner", "professor")), _ASSIGNMENTS.c.status == "active")
        .distinct()
    ).all()
    students = {
        (row.user_id, row.studio_id)
        for row in connection.execute(
            sa.select(_ASSIGNMENTS.c.user_id, _ASSIGNMENTS.c.studio_id).where(
                _ASSIGNMENTS.c.role == "student", _ASSIGNMENTS.c.status == "active"
            )
        )
    }
    rows = [
        {
            "id": _migration_row_id(user_id, studio_id),
            "user_id": user_id,
            "role": "student",
            "studio_id": studio_id,
            "status": "active",
        }
        for user_id, studio_id in staff
        if (user_id, studio_id) not in students
    ]
    if rows:
        op.bulk_insert(_ASSIGNMENTS, rows)


def downgrade() -> None:
    connection = op.get_bind()
    staff = connection.execute(
        sa.select(_ASSIGNMENTS.c.user_id, _ASSIGNMENTS.c.studio_id)
        .where(_ASSIGNMENTS.c.role == "student")
        .distinct()
    ).all()
    ours = [_migration_row_id(user_id, studio_id) for user_id, studio_id in staff]
    if ours:
        connection.execute(sa.delete(_ASSIGNMENTS).where(_ASSIGNMENTS.c.id.in_(ours)))
