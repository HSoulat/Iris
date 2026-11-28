"""Editable profile fields on identity users (feature 011, T006).

Adds the split name (``given_name``, ``family_name``), the optional public display name,
phone, postal address, birth date, and the ``profile_version`` used as ETag. Existing names
are split once (research R3): the last whitespace-separated word becomes ``family_name``
and the rest ``given_name``; a one-word name goes to ``given_name`` with an empty family
name. ``display_name`` is untouched, so the downgrade only drops the added columns.

Revision ID: 0009_profile_fields
Revises: 0008_staff_student_role
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0009_profile_fields"
down_revision: str | None = "0008_staff_student_role"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_USERS = sa.table(
    "identity_users",
    sa.column("id", sa.Uuid),
    sa.column("display_name", sa.String),
    sa.column("given_name", sa.String),
    sa.column("family_name", sa.String),
)

_ADDRESS_CHECK = "ck_identity_users_address_all_or_nothing"
_ADDRESS_CONDITION = (
    "(address_line1 IS NULL) = (address_postcode IS NULL) AND "
    "(address_line1 IS NULL) = (address_city IS NULL) AND "
    "(address_line1 IS NULL) = (address_country IS NULL)"
)


def _split_name(display_name: str) -> tuple[str, str]:
    """Return ``(given_name, family_name)``; keep in step with ``split_display_name``."""
    words = display_name.split()
    if not words:
        return "", ""
    if len(words) == 1:
        return words[0][:80], ""
    return " ".join(words[:-1])[:80], words[-1][:80]


def upgrade() -> None:
    with op.batch_alter_table("identity_users") as batch:
        batch.add_column(sa.Column("given_name", sa.String(80), nullable=True))
        batch.add_column(sa.Column("family_name", sa.String(80), nullable=False, server_default=""))
        batch.add_column(sa.Column("public_display_name", sa.String(60), nullable=True))
        batch.add_column(sa.Column("phone", sa.String(24), nullable=True))
        batch.add_column(sa.Column("address_line1", sa.String(120), nullable=True))
        batch.add_column(sa.Column("address_line2", sa.String(120), nullable=True))
        batch.add_column(sa.Column("address_postcode", sa.String(20), nullable=True))
        batch.add_column(sa.Column("address_city", sa.String(80), nullable=True))
        batch.add_column(sa.Column("address_country", sa.String(60), nullable=True))
        batch.add_column(sa.Column("birth_date", sa.Date, nullable=True))
        batch.add_column(
            sa.Column("profile_version", sa.Integer, nullable=False, server_default="1")
        )

    connection = op.get_bind()
    for row in connection.execute(sa.select(_USERS.c.id, _USERS.c.display_name)).all():
        given, family = _split_name(row.display_name or "")
        connection.execute(
            sa.update(_USERS)
            .where(_USERS.c.id == row.id)
            .values(given_name=given, family_name=family)
        )

    with op.batch_alter_table("identity_users") as batch:
        batch.alter_column("given_name", existing_type=sa.String(80), nullable=False)
        batch.create_check_constraint(_ADDRESS_CHECK, _ADDRESS_CONDITION)

    # At most one pending change per person; the raw token is never stored.
    op.create_table(
        "identity_email_changes",
        sa.Column(
            "user_id",
            sa.Uuid,
            sa.ForeignKey("identity_users.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column("new_email", sa.String(320), nullable=False),
        sa.Column("token_hash", sa.String(64), nullable=False),
        sa.Column("requested_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("new_email", name="uq_identity_email_changes_new_email"),
        sa.UniqueConstraint("token_hash", name="uq_identity_email_changes_token_hash"),
    )


def downgrade() -> None:
    op.drop_table("identity_email_changes")
    with op.batch_alter_table("identity_users") as batch:
        batch.drop_constraint(_ADDRESS_CHECK, type_="check")
        for column in (
            "profile_version",
            "birth_date",
            "address_country",
            "address_city",
            "address_postcode",
            "address_line2",
            "address_line1",
            "phone",
            "public_display_name",
            "family_name",
            "given_name",
        ):
            batch.drop_column(column)
