"""Shared SQLAlchemy declarative base for commerce-owned persistence."""

from sqlalchemy.orm import DeclarativeBase


class Base(DeclarativeBase):
    """Base class for commerce service models."""
