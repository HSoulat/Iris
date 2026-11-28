"""Versioned REST routes for the studio service."""

from fastapi import APIRouter

from studio.api.admin_stats import router as admin_stats_router
from studio.api.appearance import router as appearance_router
from studio.api.attention import router as attention_router
from studio.api.class_levels import router as class_levels_router
from studio.api.class_series import router as class_series_router
from studio.api.locations import router as locations_router
from studio.api.media import router as media_router
from studio.api.presentation import router as presentation_router
from studio.api.support_actions import router as support_actions_router

router = APIRouter()
router.include_router(presentation_router)
router.include_router(media_router)
router.include_router(class_levels_router)
router.include_router(locations_router)
router.include_router(class_series_router)
router.include_router(admin_stats_router)
router.include_router(attention_router)
router.include_router(support_actions_router)
router.include_router(appearance_router)
