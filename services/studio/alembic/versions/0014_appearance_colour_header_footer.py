"""Header, footer, and announcement of the site appearance (feature 007, US12, T129).

Adds the nullable ``announcement`` and ``footer`` JSON columns to ``studio_appearances`` and
converts every stored menu (draft, published, and previous, so a restore cannot bring back a
005 menu) from the 005 entry shape ``{key, visible}`` to the 007 shape
``{kind: route|page|external, id, visible, url?, label?}``. The downgrade converts back and
drops what 005 cannot hold: external entries and custom labels. An empty or missing menu is
left as it is. The conversion is plain Python over the JSON, so it runs on SQLite and
PostgreSQL alike.

Revision chain note: US14's colour columns (``secondary_color``, ``color_intensity``,
``header_color``, ``footer_color``) live in ``0016_appearance_colour_roles``, because this
revision was already pushed.

Revision ID: 0014_appearance_header_footer
Revises: 0013_content_media_refs
"""

import json
from collections.abc import Sequence
from typing import Any
from uuid import UUID

import sqlalchemy as sa
from alembic import op

revision: str = "0014_appearance_header_footer"
down_revision: str | None = "0013_content_media_refs"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_ROUTES = ("home", "schedule", "teachers", "news")

_appearances = sa.table(
    "studio_appearances",
    sa.column("id", sa.Uuid()),
    sa.column("menu", sa.JSON()),
)


def _to_007(entry: Any) -> Any:
    """One 005 entry as a 007 entry; anything else is left as it is."""
    if not isinstance(entry, dict) or "key" not in entry:
        return entry
    key = entry["key"]
    visible = bool(entry.get("visible", True))
    if key in _ROUTES:
        return {"kind": "route", "id": key, "visible": visible}
    if isinstance(key, str) and key.startswith("page:"):
        try:
            return {"kind": "page", "id": str(UUID(key.removeprefix("page:"))), "visible": visible}
        except ValueError:
            return entry
    return entry


def _to_005(entry: Any) -> dict[str, Any] | None:
    """One 007 entry as a 005 entry, or None for an external entry."""
    if not isinstance(entry, dict) or "kind" not in entry:
        return entry
    visible = bool(entry.get("visible", True))
    if entry["kind"] == "route":
        return {"key": entry.get("id"), "visible": visible}
    if entry["kind"] == "page":
        return {"key": f"page:{entry.get('id')}", "visible": visible}
    return None


def _convert_menus(convert: Any) -> None:
    connection = op.get_bind()
    for row_id, menu in connection.execute(sa.select(_appearances.c.id, _appearances.c.menu)):
        if isinstance(menu, str):
            menu = json.loads(menu)
        if not menu:
            continue
        converted = [item for item in (convert(entry) for entry in menu) if item is not None]
        connection.execute(
            sa.update(_appearances).where(_appearances.c.id == row_id).values(menu=converted)
        )


def upgrade() -> None:
    op.add_column("studio_appearances", sa.Column("announcement", sa.JSON(), nullable=True))
    op.add_column("studio_appearances", sa.Column("footer", sa.JSON(), nullable=True))
    _convert_menus(_to_007)


def downgrade() -> None:
    _convert_menus(_to_005)
    with op.batch_alter_table("studio_appearances") as batch:
        batch.drop_column("footer")
        batch.drop_column("announcement")
