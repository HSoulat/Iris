"""Database engine and session configuration for the notifications service."""

import logging
import os
from collections.abc import AsyncIterator

from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

logger = logging.getLogger(__name__)
DATABASE_URL = os.environ.get("NOTIFICATIONS_DATABASE_URL")
engine = create_async_engine(DATABASE_URL, pool_pre_ping=True) if DATABASE_URL else None
session_factory = async_sessionmaker(engine, expire_on_commit=False) if engine else None


async def get_session() -> AsyncIterator[AsyncSession]:
    """Yield a database session or fail explicitly when storage is not configured."""
    if session_factory is None:
        raise RuntimeError("NOTIFICATIONS_DATABASE_URL must be configured")
    async with session_factory() as session:
        yield session


async def database_ready() -> bool:
    """Check notifications database connectivity for readiness."""
    if engine is None:
        return False
    try:
        async with engine.connect() as connection:
            await connection.exec_driver_sql("SELECT 1")
        return True
    except SQLAlchemyError:
        logger.warning("Notifications database readiness check failed", exc_info=True)
        return False


async def dispose_database() -> None:
    """Dispose the configured engine during application shutdown."""
    if engine is not None:
        await engine.dispose()
