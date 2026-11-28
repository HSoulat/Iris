"""Shared SQLAlchemy declarative base for notification-owned persistence."""

from sqlalchemy.orm import DeclarativeBase


class Base(DeclarativeBase):
    """Base class for notifications service models."""
