"""Feature 003: test accounts and test sessions for the development sign-in bypass.

Revision ID: 0004_test_signin
Revises: 0005_web_experience

Feature 002's `0005_web_experience` landed first and is already applied in the test cluster,
so this revision chains after it rather than between 0003 and 0005.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0004_test_signin"
down_revision: str | None = "0005_web_experience"
branch_labels: Sequence[str] | None = None
depends_on: Sequence[str] | None = None

TEST_ACCOUNT_IDENTITY = (
    "is_test_account = false OR (identity_subject LIKE 'iris-test:%' AND email LIKE '%.invalid')"
)


def upgrade() -> None:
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


def downgrade() -> None:
    with op.batch_alter_table("identity_application_sessions") as batch:
        batch.drop_column("is_test_session")
    with op.batch_alter_table("identity_users") as batch:
        batch.drop_constraint("ck_identity_users_test_account_identity", type_="check")
        batch.drop_column("is_test_account")
