"""Authorization requests for the web sign-in (feature 014, T012).

Adds ``identity_authorization_requests``: one single-use row per started sign-in, holding the
digests of the state and the binding cookie, the nonce, the PKCE verifier, the mode, the
validated return target, and (for re-verification) the session being refreshed.

Also retires the test sign-in bypass (FR-013): sessions flagged ``is_test_session`` are revoked,
then ``is_test_session``, ``is_test_account`` and ``ck_identity_users_test_account_identity``
are dropped. The downgrade restores the columns and the CHECK (as created by 0004).

Revision ID: 0010_web_sign_in
Revises: 0009_profile_fields
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0010_web_sign_in"
down_revision: str | None = "0009_profile_fields"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


TEST_ACCOUNT_IDENTITY = (
    "is_test_account = false OR (identity_subject LIKE 'iris-test:%' AND email LIKE '%.invalid')"
)


def upgrade() -> None:
    op.execute(
        sa.text(
            "UPDATE identity_application_sessions SET revoked_at = CURRENT_TIMESTAMP "
            "WHERE is_test_session AND revoked_at IS NULL"
        )
    )
    with op.batch_alter_table("identity_application_sessions") as batch:
        batch.drop_column("is_test_session")
    with op.batch_alter_table("identity_users") as batch:
        batch.drop_constraint("ck_identity_users_test_account_identity", type_="check")
        batch.drop_column("is_test_account")
    op.create_table(
        "identity_authorization_requests",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("state_digest", sa.Text(), nullable=False),
        sa.Column("binding_digest", sa.Text(), nullable=False),
        sa.Column("nonce", sa.Text(), nullable=False),
        sa.Column("code_verifier", sa.Text(), nullable=False),
        sa.Column("mode", sa.Text(), nullable=False),
        sa.Column("return_to", sa.Text(), nullable=False),
        sa.Column(
            "session_id",
            sa.Uuid(),
            sa.ForeignKey("identity_application_sessions.id", ondelete="CASCADE"),
        ),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()
        ),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("state_digest", name="uq_identity_authorization_requests_state"),
        sa.CheckConstraint(
            "mode in ('sign-in', 'register', 'reauthenticate')",
            name="ck_identity_authorization_requests_mode",
        ),
    )


def downgrade() -> None:
    op.drop_table("identity_authorization_requests")
    with op.batch_alter_table("identity_users") as batch:
        batch.add_column(
            sa.Column("is_test_account", sa.Boolean(), nullable=False, server_default=sa.false())
        )
        batch.create_check_constraint(
            "ck_identity_users_test_account_identity", TEST_ACCOUNT_IDENTITY
        )
    with op.batch_alter_table("identity_application_sessions") as batch:
        batch.add_column(
            sa.Column("is_test_session", sa.Boolean(), nullable=False, server_default=sa.false())
        )
