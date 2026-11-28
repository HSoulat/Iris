"""Indexes behind admin list filters and cursor pages (feature 002, T110, FR-028).

Security audit events: ``(occurred_at, id)`` page order and ``(event_type | actor | subject,
occurred_at)`` filters. Teacher invitations: ``lower(email)`` prefix search and the
``(created_at, id)`` page order. Indexes only; the audit table stays append-only.

Revision ID: 0007_admin_list_indexes
Revises: 0006_invitation_attempt_limits
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0007_admin_list_indexes"
down_revision: str | None = "0006_invitation_attempt_limits"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_INDEXES = (
    ("ix_identity_audit_page_order", "identity_security_audit_events", ["occurred_at", "id"]),
    (
        "ix_identity_audit_event_type",
        "identity_security_audit_events",
        ["event_type", "occurred_at"],
    ),
    (
        "ix_identity_audit_actor",
        "identity_security_audit_events",
        ["actor_user_id", "occurred_at"],
    ),
    (
        "ix_identity_audit_subject",
        "identity_security_audit_events",
        ["subject_user_id", "occurred_at"],
    ),
    (
        "ix_identity_teacher_invitations_email_lower",
        "identity_teacher_invitations",
        [sa.text("lower(email)")],
    ),
    (
        "ix_identity_teacher_invitations_page_order",
        "identity_teacher_invitations",
        ["created_at", "id"],
    ),
)


def upgrade() -> None:
    for name, table, columns in _INDEXES:
        op.create_index(name, table, columns)


def downgrade() -> None:
    for name, table, _ in reversed(_INDEXES):
        op.drop_index(name, table_name=table)
