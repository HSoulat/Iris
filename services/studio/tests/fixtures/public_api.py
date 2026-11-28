"""Helpers for exercising the public catalog API against a chosen database."""

from collections.abc import AsyncIterator, Mapping
from contextlib import asynccontextmanager
from uuid import UUID

import httpx
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from studio.db import get_session
from studio.identity_directory import get_identity_directory
from studio.main import app


class StubTeacherDirectory:
    """Identity directory fake that resolves known teacher IDs to display names."""

    def __init__(self, names: Mapping[UUID, str]) -> None:
        self.names = dict(names)

    async def get_teacher_display_names(
        self, studio_id: UUID, teacher_ids: set[UUID]
    ) -> dict[UUID, str]:
        return {teacher_id: self.names[teacher_id] for teacher_id in teacher_ids}

    async def get_active_teacher_names(
        self, studio_id: UUID, teacher_ids: set[UUID]
    ) -> dict[UUID, str]:
        """Return only the known (active) teachers, as Identity omits the others."""
        return {
            teacher_id: self.names[teacher_id]
            for teacher_id in teacher_ids
            if teacher_id in self.names
        }


@asynccontextmanager
async def public_api_client(
    sessions: async_sessionmaker[AsyncSession],
    teacher_names: Mapping[UUID, str],
) -> AsyncIterator[httpx.AsyncClient]:
    """Yield an HTTP client whose requests use ``sessions`` and a stub teacher directory."""

    async def get_test_session() -> AsyncIterator[AsyncSession]:
        async with sessions() as session:
            yield session

    previous_overrides = app.dependency_overrides.copy()
    app.dependency_overrides[get_session] = get_test_session
    app.dependency_overrides[get_identity_directory] = lambda: StubTeacherDirectory(teacher_names)
    try:
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app),
            base_url="http://test",
        ) as client:
            yield client
    finally:
        app.dependency_overrides.clear()
        app.dependency_overrides.update(previous_overrides)
