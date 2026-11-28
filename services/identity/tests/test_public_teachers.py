"""Public teacher projection tests for active, studio-scoped profiles."""

import asyncio
from uuid import uuid4

import httpx
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from identity.db import get_session
from identity.main import app
from identity.models import Base, RoleAssignment, User


def test_public_teacher_endpoint_exposes_only_active_scoped_names() -> None:
    async def run() -> None:
        engine = create_async_engine("sqlite+aiosqlite:///:memory:")
        async with engine.begin() as connection:
            await connection.run_sync(
                lambda sync_connection: Base.metadata.create_all(sync_connection)
            )
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        studio_id = uuid4()
        other_studio_id = uuid4()
        active_teacher_id = uuid4()
        owner_id = uuid4()
        student_id = uuid4()
        disabled_teacher_id = uuid4()
        other_studio_teacher_id = uuid4()

        active_users = [
            User(
                id=active_teacher_id,
                identity_subject="subject-teacher",
                email="teacher@example.test",
                display_name="Maya Chen",
                status="active",
            ),
            User(
                id=owner_id,
                identity_subject="subject-owner",
                email="owner@example.test",
                display_name="Alex Rivera",
                status="active",
            ),
            User(
                id=student_id,
                identity_subject="subject-student",
                email="student@example.test",
                display_name="Private Student",
                status="active",
            ),
            User(
                id=disabled_teacher_id,
                identity_subject="subject-disabled",
                email="disabled@example.test",
                display_name="Disabled Teacher",
                status="disabled",
            ),
            User(
                id=other_studio_teacher_id,
                identity_subject="subject-other",
                email="other@example.test",
                display_name="Other Studio Teacher",
                status="active",
            ),
        ]
        async with sessions() as session, session.begin():
            session.add_all(active_users)
            session.add_all(
                [
                    RoleAssignment(
                        user_id=active_teacher_id,
                        role="professor",
                        studio_id=studio_id,
                        status="active",
                    ),
                    RoleAssignment(
                        user_id=owner_id,
                        role="owner",
                        studio_id=studio_id,
                        status="active",
                    ),
                    RoleAssignment(
                        user_id=student_id,
                        role="student",
                        studio_id=studio_id,
                        status="active",
                    ),
                    RoleAssignment(
                        user_id=disabled_teacher_id,
                        role="professor",
                        studio_id=studio_id,
                        status="revoked",
                    ),
                    RoleAssignment(
                        user_id=other_studio_teacher_id,
                        role="professor",
                        studio_id=other_studio_id,
                        status="active",
                    ),
                ]
            )

        async def get_test_session():
            async with sessions() as session:
                yield session

        previous_overrides = app.dependency_overrides.copy()
        app.dependency_overrides[get_session] = get_test_session
        try:
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=app),
                base_url="http://test",
            ) as client:
                response = await client.get(
                    "/api/v1/public/teachers",
                    params=[
                        ("studioId", str(studio_id)),
                        ("ids", str(active_teacher_id)),
                        ("ids", str(owner_id)),
                        ("ids", str(student_id)),
                        ("ids", str(disabled_teacher_id)),
                        ("ids", str(other_studio_teacher_id)),
                    ],
                )
            assert response.status_code == 200, response.text
            assert response.json() == {
                "items": [
                    {"id": str(user_id), "displayName": display_name}
                    for user_id, display_name in sorted(
                        [
                            (active_teacher_id, "Maya Chen"),
                            (owner_id, "Alex Rivera"),
                        ],
                        key=lambda item: item[0],
                    )
                ]
            }
            assert "email" not in response.text
            assert "Private Student" not in response.text
        finally:
            app.dependency_overrides.clear()
            app.dependency_overrides.update(previous_overrides)
            await engine.dispose()

    asyncio.run(run())
