"""Create identity-owned application records.

Revision ID: 0001_identity_core
Revises:
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0001_identity_core"
down_revision: str | None = None
branch_labels: Sequence[str] | None = None
depends_on: Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "identity_users",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("identity_subject", sa.String(length=255), nullable=False),
        sa.Column("email", sa.String(length=320), nullable=False),
        sa.Column("display_name", sa.String(length=160), nullable=False),
        sa.Column("status", sa.String(length=16), nullable=False),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.CheckConstraint("email = lower(email)", name="ck_identity_users_email_normalized"),
        sa.CheckConstraint("status in ('active', 'disabled')", name="ck_identity_users_status"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("email"),
        sa.UniqueConstraint("identity_subject"),
    )
    op.create_table(
        "identity_role_assignments",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("role", sa.String(length=16), nullable=False),
        sa.Column("studio_id", sa.Uuid(), nullable=False),
        sa.Column("status", sa.String(length=16), nullable=False),
        sa.Column("granted_by", sa.Uuid(), nullable=True),
        sa.Column(
            "granted_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint(
            "role in ('student', 'professor', 'owner')",
            name="ck_identity_role_assignments_role",
        ),
        sa.CheckConstraint(
            "status in ('active', 'revoked')",
            name="ck_identity_role_assignments_status",
        ),
        sa.ForeignKeyConstraint(["granted_by"], ["identity_users.id"], ondelete="SET NULL"),
        sa.ForeignKeyConstraint(["user_id"], ["identity_users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "uq_identity_active_teacher_role",
        "identity_role_assignments",
        ["studio_id", "role"],
        unique=True,
        postgresql_where=sa.text("status = 'active' AND role IN ('owner', 'professor')"),
        sqlite_where=sa.text("status = 'active' AND role IN ('owner', 'professor')"),
    )
    op.create_index(
        "uq_identity_active_user_role",
        "identity_role_assignments",
        ["user_id", "role", "studio_id"],
        unique=True,
        postgresql_where=sa.text("status = 'active'"),
        sqlite_where=sa.text("status = 'active'"),
    )
    op.create_table(
        "identity_application_sessions",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("session_type", sa.String(length=16), nullable=False),
        sa.Column("provider_session_id", sa.String(length=255), nullable=True),
        sa.Column("credential_digest", sa.String(length=128), nullable=True),
        sa.Column("csrf_secret_digest", sa.String(length=128), nullable=True),
        sa.Column(
            "issued_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column(
            "last_activity_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("mfa_authenticated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint(
            "session_type in ('web', 'native')",
            name="ck_identity_sessions_type",
        ),
        sa.ForeignKeyConstraint(["user_id"], ["identity_users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("credential_digest"),
    )
    op.create_index(
        "ix_identity_application_sessions_user_id",
        "identity_application_sessions",
        ["user_id"],
    )
    op.create_table(
        "identity_teacher_invitations",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("email", sa.String(length=320), nullable=False),
        sa.Column("token_digest", sa.String(length=128), nullable=False),
        sa.Column("invited_by_user_id", sa.Uuid(), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("accepted_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.CheckConstraint(
            "accepted_at IS NULL OR revoked_at IS NULL",
            name="ck_identity_invitation_terminal_state",
        ),
        sa.ForeignKeyConstraint(["invited_by_user_id"], ["identity_users.id"]),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("token_digest"),
    )
    op.create_index(
        "ix_identity_teacher_invitations_email",
        "identity_teacher_invitations",
        ["email"],
    )
    op.create_table(
        "identity_security_audit_events",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("actor_user_id", sa.Uuid(), nullable=True),
        sa.Column("subject_user_id", sa.Uuid(), nullable=True),
        sa.Column("event_type", sa.String(length=100), nullable=False),
        sa.Column(
            "occurred_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column("request_id", sa.String(length=128), nullable=True),
        sa.Column("source_ip", sa.String(length=45), nullable=True),
        sa.Column("metadata", sa.JSON(), nullable=False),
        sa.CheckConstraint("event_type <> ''", name="ck_identity_audit_event_type"),
        sa.ForeignKeyConstraint(["actor_user_id"], ["identity_users.id"], ondelete="SET NULL"),
        sa.ForeignKeyConstraint(["subject_user_id"], ["identity_users.id"], ondelete="SET NULL"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "ix_identity_audit_occurred_at",
        "identity_security_audit_events",
        ["occurred_at"],
    )


def downgrade() -> None:
    op.drop_index("ix_identity_audit_occurred_at", table_name="identity_security_audit_events")
    op.drop_table("identity_security_audit_events")
    op.drop_index(
        "ix_identity_teacher_invitations_email", table_name="identity_teacher_invitations"
    )
    op.drop_table("identity_teacher_invitations")
    op.drop_index(
        "ix_identity_application_sessions_user_id",
        table_name="identity_application_sessions",
    )
    op.drop_table("identity_application_sessions")
    op.drop_index("uq_identity_active_user_role", table_name="identity_role_assignments")
    op.drop_index("uq_identity_active_teacher_role", table_name="identity_role_assignments")
    op.drop_table("identity_role_assignments")
    op.drop_table("identity_users")
