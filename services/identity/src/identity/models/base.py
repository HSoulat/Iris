"""Shared SQLAlchemy declarative base for identity-owned persistence."""

from sqlalchemy.orm import DeclarativeBase


class Base(DeclarativeBase):
    """Base class for identity service models."""
