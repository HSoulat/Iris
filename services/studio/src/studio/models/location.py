"""Owner-managed studio locations (feature 004, FR-029): rooms where classes take place."""

from datetime import datetime
from uuid import UUID, uuid4

from sqlalchemy import CheckConstraint, DateTime, Integer, String, UniqueConstraint, Uuid, func
from sqlalchemy.orm import Mapped, mapped_column

from studio.models.base import Base


class Location(Base):
    """A named room; deactivated rather than deleted so past and booked classes keep it.

    ``name_key`` is the name lower-cased with whitespace collapsed (see
    :func:`studio.domain.locations.location_name_key`) and is unique across every status, so
    "Salle 1" and "salle  1 " can never both exist.
    """

    __tablename__ = "studio_locations"
    __table_args__ = (
        CheckConstraint("length(name) BETWEEN 1 AND 80", name="ck_studio_locations_name"),
        CheckConstraint("status in ('active', 'inactive')", name="ck_studio_locations_status"),
        CheckConstraint("position >= 1", name="ck_studio_locations_position"),
        UniqueConstraint("name_key", name="uq_studio_locations_name_key"),
    )

    id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid4)
    name: Mapped[str] = mapped_column(String(80), nullable=False)
    name_key: Mapped[str] = mapped_column(String(80), nullable=False)
    status: Mapped[str] = mapped_column(
        String(16), nullable=False, default="active", server_default="active"
    )
    position: Mapped[int] = mapped_column(Integer, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now()
    )
