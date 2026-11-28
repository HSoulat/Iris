"""Non-production command for initializing Iris's singleton studio profile.

Also seeds a published presentation and, for each ``--teacher-id``, a published teacher
profile, so a fresh environment has a complete home page (feature 002, T046).
"""

import argparse
import asyncio
import json
import os
import re
from typing import Any
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from studio import db
from studio.models import Studio, StudioPresentation, TeacherProfile

_ALLOWED_SEED_ENVIRONMENTS = frozenset({"development", "test"})
_CURRENCY_PATTERN = re.compile(r"[A-Z]{3}\Z")
_SEED_ACTOR = UUID("00000000-0000-0000-0000-000000000000")
_SEED_PRESENTATION = {
    "tagline": "Un yoga doux et attentif, au cœur du quartier",
    "tagline_en": "Gentle, attentive yoga in the heart of the neighbourhood",
    "introduction": (
        "<p>Iris est un petit studio de quartier. Nos cours sont ouverts à tous les "
        "niveaux, en petits groupes, pour pratiquer à son rythme.</p>"
    ),
    "introduction_en": (
        "<p>Iris is a small neighbourhood studio. Our classes welcome every level, "
        "in small groups, so you can practise at your own pace.</p>"
    ),
    "practical_info": {
        "address": "12 rue des Lilas, 75019 Paris",
        "directions": "Métro Place des Fêtes, sortie 2",
        "directions_en": "Place des Fêtes metro, exit 2",
        "phone": "+33 1 23 45 67 89",
        "email": "bonjour@iris.test",
        "opening_notes": "Accueil 15 minutes avant chaque cours",
        "opening_notes_en": "We open 15 minutes before each class",
    },
}
_SEED_BIO = (
    "Enseigne un yoga accessible, attentif à la respiration et au confort de chacun.",
    "Teaches accessible yoga focused on breathing and everyone's comfort.",
)


def require_seed_environment() -> None:
    """Permit fixture seeding only in explicitly marked development/test environments."""
    environment = os.environ.get("IRIS_ENV")
    if environment not in _ALLOWED_SEED_ENVIRONMENTS:
        raise RuntimeError("Studio seeding requires IRIS_ENV=development or IRIS_ENV=test")


async def seed_single_studio(
    *,
    name: str,
    timezone: str,
    currency: str,
    description: str = "",
    location: dict[str, Any] | None = None,
    session_factory: async_sessionmaker[AsyncSession] | None = None,
) -> UUID:
    """Create or verify the only studio row without overwriting existing configuration."""
    require_seed_environment()
    cleaned_name = name.strip()
    if not cleaned_name:
        raise ValueError("Studio name must not be empty")
    try:
        ZoneInfo(timezone)
    except (ValueError, ZoneInfoNotFoundError) as exc:
        raise ValueError("Studio timezone must be a valid IANA timezone") from exc
    if not _CURRENCY_PATTERN.fullmatch(currency):
        raise ValueError("Studio currency must be a three-letter uppercase ISO code")

    factory = session_factory or db.session_factory
    if factory is None:
        raise RuntimeError("STUDIO_DATABASE_URL must be configured")

    async with factory() as session:
        async with session.begin():
            existing = await session.scalar(select(Studio))
            if existing is not None:
                if (
                    existing.name != cleaned_name
                    or existing.timezone != timezone
                    or existing.currency != currency
                ):
                    raise RuntimeError(
                        "The singleton studio already exists with different settings"
                    )
                await _seed_presentation(session)
                return existing.id

            studio_id = uuid4()
            await _seed_presentation(session)
            session.add(
                Studio(
                    id=studio_id,
                    name=cleaned_name,
                    timezone=timezone,
                    currency=currency,
                    description=description,
                    location=location or {},
                )
            )
            return studio_id


async def _seed_presentation(session: AsyncSession) -> None:
    if await session.scalar(select(StudioPresentation.id).limit(1)) is not None:
        return
    for state in ("draft", "published"):
        session.add(
            StudioPresentation(state=state, updated_by_user_id=_SEED_ACTOR, **_SEED_PRESENTATION)
        )


async def seed_teacher_profiles(
    teacher_ids: list[UUID],
    *,
    session_factory: async_sessionmaker[AsyncSession] | None = None,
) -> None:
    """Publish a placeholder bio for each teacher that has no profile yet; never overwrites."""
    require_seed_environment()
    factory = session_factory or db.session_factory
    if factory is None:
        raise RuntimeError("STUDIO_DATABASE_URL must be configured")
    async with factory() as session, session.begin():
        for teacher_id in teacher_ids:
            if await session.get(TeacherProfile, teacher_id) is None:
                session.add(
                    TeacherProfile(
                        teacher_user_id=teacher_id,
                        bio=_SEED_BIO[0],
                        bio_en=_SEED_BIO[1],
                        published=True,
                    )
                )


def main() -> None:
    """Run the explicitly non-production studio seed command."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--name", required=True)
    parser.add_argument("--timezone", required=True)
    parser.add_argument("--currency", required=True)
    parser.add_argument("--description", default="")
    parser.add_argument("--location-json", default="{}")
    parser.add_argument("--teacher-id", type=UUID, action="append", default=[])
    args = parser.parse_args()
    try:
        location = json.loads(args.location_json)
    except json.JSONDecodeError as exc:
        parser.error(f"--location-json must be valid JSON: {exc}")
    if not isinstance(location, dict):
        parser.error("--location-json must contain a JSON object")

    async def run() -> UUID:
        # One event loop: the pooled engine's connections belong to the loop that opened them.
        studio_id = await seed_single_studio(
            name=args.name,
            timezone=args.timezone,
            currency=args.currency,
            description=args.description,
            location=location,
        )
        if args.teacher_id:
            await seed_teacher_profiles(args.teacher_id)
        return studio_id

    print(asyncio.run(run()))


if __name__ == "__main__":
    main()
