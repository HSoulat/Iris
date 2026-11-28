"""Untrusted logo and browser-tab icon uploads (feature 005, research §8).

Every upload is treated as hostile:

1. its size is checked **before** decoding (logo 2 MB, icon 1 MB);
2. Pillow's decompression-bomb guard is lowered to 16 megapixels, and anything above
   4000 × 4000 is refused;
3. the type is detected by decoding, never from the file name or the declared content type,
   and only PNG, JPEG, and WebP are accepted (SVG is refused: it can carry script);
4. the image is verified, reopened, oriented, and re-encoded, which drops all metadata
   (EXIF, GPS, colour profiles, text chunks).

Feature 002's photo upload (002 T122) should reuse :func:`decode_untrusted_image`.
"""

from __future__ import annotations

import io
import warnings
from dataclasses import dataclass

from PIL import Image, ImageOps

Image.MAX_IMAGE_PIXELS = 16_000_000

LOGO_MAX_BYTES = 2 * 1024 * 1024
ICON_MAX_BYTES = 1024 * 1024
MAX_SIDE = 4000
ICON_MIN_SIDE = 32
LOGO_BOX = (480, 160)
ICON_SIZES = (192, 32)
_ACCEPTED_FORMATS = frozenset({"PNG", "JPEG", "WEBP"})


class ImageRejected(Exception):
    """The upload was refused; ``code`` is the stable problem code, ``status`` the HTTP one."""

    def __init__(self, code: str, status: int, detail: str) -> None:
        super().__init__(detail)
        self.code = code
        self.status = status
        self.detail = detail


@dataclass(frozen=True)
class EncodedImage:
    """A re-encoded upload ready to store as a ``BrandAsset``."""

    content_type: str
    data: bytes
    width: int
    height: int
    data_small: bytes | None = None


def decode_untrusted_image(data: bytes, max_bytes: int) -> Image.Image:
    """Decode an uploaded PNG, JPEG, or WebP defensively; raise :class:`ImageRejected`."""
    if len(data) > max_bytes:
        raise ImageRejected("appearance.image_too_large", 413, "The file is too large")
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            probe = Image.open(io.BytesIO(data))
            image_format = probe.format
            width, height = probe.size
            if image_format not in _ACCEPTED_FORMATS:
                raise ImageRejected("appearance.image_type", 415, "Unsupported image type")
            if width > MAX_SIDE or height > MAX_SIDE:
                raise ImageRejected(
                    "appearance.image_dimensions", 422, "The image dimensions are too large"
                )
            probe.verify()
            image = Image.open(io.BytesIO(data))
            image.load()
    except ImageRejected:
        raise
    except (Image.DecompressionBombError, Image.DecompressionBombWarning):
        raise ImageRejected(
            "appearance.image_dimensions", 422, "The image dimensions are too large"
        ) from None
    except Exception:  # noqa: BLE001 - any decoder failure means "not an accepted image"
        raise ImageRejected("appearance.image_type", 415, "The file is not a valid image") from None
    image = ImageOps.exif_transpose(image)
    return image.convert("RGBA")


def _encode(image: Image.Image, image_format: str, **options) -> bytes:
    buffer = io.BytesIO()
    image.save(buffer, format=image_format, **options)
    return buffer.getvalue()


def logo_variant(data: bytes) -> EncodedImage:
    """WebP with transparency, fitted into 480 × 160 and never upscaled."""
    image = decode_untrusted_image(data, LOGO_MAX_BYTES)
    image.thumbnail(LOGO_BOX, Image.Resampling.LANCZOS)
    return EncodedImage(
        content_type="image/webp",
        data=_encode(image, "WEBP", quality=90, method=6),
        width=image.width,
        height=image.height,
    )


def icon_variants(data: bytes) -> EncodedImage:
    """Square PNGs (192 and 32 px); the image is padded on transparency, never cropped."""
    image = decode_untrusted_image(data, ICON_MAX_BYTES)
    if image.width < ICON_MIN_SIDE or image.height < ICON_MIN_SIDE:
        raise ImageRejected(
            "appearance.image_dimensions", 422, "The icon must be at least 32 × 32 pixels"
        )
    side = max(image.size)
    square = Image.new("RGBA", (side, side), (0, 0, 0, 0))
    square.paste(image, ((side - image.width) // 2, (side - image.height) // 2))
    large, small = (square.resize((size, size), Image.Resampling.LANCZOS) for size in ICON_SIZES)
    return EncodedImage(
        content_type="image/png",
        data=_encode(large, "PNG", optimize=True),
        width=large.width,
        height=large.height,
        data_small=_encode(small, "PNG", optimize=True),
    )
