"""Shared SQLAlchemy declarative base for studio-owned persistence."""

from sqlalchemy.orm import DeclarativeBase


class Base(DeclarativeBase):
    """Base class for studio service models."""
