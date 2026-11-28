"""Colour roles of the site appearance (feature 007, US14, T137).

Adds to ``studio_appearances``: ``secondary_color`` (``#rrggbb``, nullable),
``color_intensity`` (``subtle|balanced|vivid``, default ``balanced``), and ``header_color`` and
``footer_color`` (``neutral|main|accent|secondary``, default ``neutral``). Rows that exist when
this runs are set to ``subtle`` so published sites keep the look they had; rows inserted later
read ``balanced``. Colour format is validated in ``domain/appearance.py`` (SQLite has no regular
expressions); the enums are string columns with CHECK constraints, which run on both databases.

Revision ID: 0016_appearance_colour_roles
Revises: 0015_merge_007_streams
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0016_appearance_colour_roles"
down_revision: str | Sequence[str] | None = "0015_merge_007_streams"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_TABLE = "studio_appearances"
_CHECKS = {
    "color_intensity": ("ck_studio_appearances_color_intensity", "'subtle', 'balanced', 'vivid'"),
    "header_color": (
        "ck_studio_appearances_header_color",
        "'neutral', 'main', 'accent', 'secondary'",
    ),
    "footer_color": (
        "ck_studio_appearances_footer_color",
        "'neutral', 'main', 'accent', 'secondary'",
    ),
}


def upgrade() -> None:
    with op.batch_alter_table(_TABLE) as batch:
        batch.add_column(sa.Column("secondary_color", sa.String(7), nullable=True))
        batch.add_column(
            sa.Column("color_intensity", sa.String(16), nullable=False, server_default="balanced")
        )
        for name in ("header_color", "footer_color"):
            batch.add_column(
                sa.Column(name, sa.String(16), nullable=False, server_default="neutral")
            )
        for column, (constraint, values) in _CHECKS.items():
            batch.create_check_constraint(constraint, f"{column} in ({values})")
    op.execute(sa.text(f"UPDATE {_TABLE} SET color_intensity = 'subtle'"))


def downgrade() -> None:
    with op.batch_alter_table(_TABLE) as batch:
        for constraint, _values in _CHECKS.values():
            batch.drop_constraint(constraint, type_="check")
        for column in ("footer_color", "header_color", "color_intensity", "secondary_color"):
            batch.drop_column(column)
