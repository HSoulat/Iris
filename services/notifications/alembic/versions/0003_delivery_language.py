"""Feature 002: record the language each notification is rendered in (FR-046, FR-048).

Revision ID: 0003_delivery_language
Revises: 0002_delivery_and_devices
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0003_delivery_language"
down_revision: str | None = "0002_delivery_and_devices"
branch_labels: Sequence[str] | None = None
depends_on: Sequence[str] | None = None


def upgrade() -> None:
    with op.batch_alter_table("notifications_deliveries") as batch:
        batch.add_column(
            sa.Column("language", sa.String(length=2), nullable=False, server_default="fr")
        )
        batch.create_check_constraint(
            "ck_notifications_delivery_language", "language in ('fr', 'en')"
        )


def downgrade() -> None:
    with op.batch_alter_table("notifications_deliveries") as batch:
        batch.drop_constraint("ck_notifications_delivery_language", type_="check")
        batch.drop_column("language")
