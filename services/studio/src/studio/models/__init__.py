"""Studio service persistence models."""

from studio.models.appearance import BrandAsset, StudioAppearance
from studio.models.base import Base
from studio.models.booking import Booking
from studio.models.class_admin import AttendanceRecord, ClassCancellation, ClassChangeProposal
from studio.models.class_level import ClassLevel
from studio.models.class_series import ClassSeries, SeriesChangeProposal
from studio.models.class_session import ClassSession
from studio.models.content import ContentPage, NewsPost
from studio.models.location import Location
from studio.models.media import MediaAsset, MediaReference
from studio.models.presentation import StudioPresentation, TeacherProfile
from studio.models.settlement_request import SettlementRequest
from studio.models.studio import Studio
from studio.models.support_action import SupportActionRecord
from studio.models.waitlist_entry import WaitlistEntry

__all__ = [
    "AttendanceRecord",
    "Base",
    "Booking",
    "BrandAsset",
    "ClassCancellation",
    "ClassChangeProposal",
    "ClassLevel",
    "ClassSeries",
    "ClassSession",
    "ContentPage",
    "Location",
    "MediaAsset",
    "MediaReference",
    "NewsPost",
    "SeriesChangeProposal",
    "SettlementRequest",
    "Studio",
    "StudioAppearance",
    "StudioPresentation",
    "SupportActionRecord",
    "TeacherProfile",
    "WaitlistEntry",
]
