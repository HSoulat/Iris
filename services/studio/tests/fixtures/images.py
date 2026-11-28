"""In-memory image files for the logo and browser-tab icon upload tests (feature 005, T004).

Every builder returns raw bytes, generated with Pillow at call time so the repository holds no
binary fixtures. Noise images are seeded, so their size is deterministic.
"""

from __future__ import annotations

import io
import random
import struct
import zlib

from PIL import Image


def _save(image: Image.Image, image_format: str, **options) -> bytes:
    buffer = io.BytesIO()
    image.save(buffer, format=image_format, **options)
    return buffer.getvalue()


def transparent_png(width: int = 600, height: int = 200) -> bytes:
    """A logo-like PNG: a coloured bar on a transparent background."""
    image = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    for x in range(width // 10, width - width // 10):
        for y in range(height // 3, 2 * height // 3):
            image.putpixel((x, y), (63, 107, 85, 255))
    return _save(image, "PNG")


def jpeg_with_gps() -> bytes:
    """A JPEG carrying EXIF GPS tags, which uploads must strip."""
    image = Image.new("RGB", (400, 200), (173, 83, 55))
    exif = Image.Exif()
    exif[0x010F] = "IrisCam"  # Make
    exif[0x8825] = {1: "N", 2: (48.0, 51.0, 24.0)}  # GPSInfo
    return _save(image, "JPEG", exif=exif.tobytes())


def jpeg_rotated_with_gps_and_icc() -> bytes:
    """A 400 x 200 JPEG stored sideways (EXIF orientation 6, so it displays as 200 x 400) with
    GPS tags, an ICC profile, and XMP, all of which uploads must strip."""
    image = Image.new("RGB", (400, 200), (173, 83, 55))
    image.paste((20, 60, 160), (200, 0, 400, 200))
    exif = Image.Exif()
    exif[0x0112] = 6  # Orientation: rotate 90 degrees clockwise to display
    exif[0x8825] = {1: "N", 2: (48.0, 51.0, 24.0)}  # GPSInfo
    from PIL import ImageCms

    icc = ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes()
    data = _save(image, "JPEG", exif=exif.tobytes(), icc_profile=icc)
    xmp = b"http://ns.adobe.com/xap/1.0/\x00<x:xmpmeta xmlns:x='adobe:ns:meta/'/>"
    segment = b"\xff\xe1" + struct.pack(">H", len(xmp) + 2) + xmp
    return data[:2] + segment + data[2:]


def webp_square(size: int = 256) -> bytes:
    """A square WebP suitable as a browser-tab icon."""
    return _save(Image.new("RGBA", (size, size), (31, 95, 122, 255)), "WEBP")


def tiny_png(size: int = 16) -> bytes:
    """A PNG below the 32 × 32 icon minimum."""
    return _save(Image.new("RGB", (size, size), (0, 0, 0)), "PNG")


def noise_png(min_bytes: int) -> bytes:
    """A PNG of random noise of at least ``min_bytes`` (noise does not compress)."""
    rng = random.Random(5)
    side = 256
    while True:
        image = Image.frombytes("RGB", (side, side), rng.randbytes(side * side * 3))
        data = _save(image, "PNG")
        if len(data) >= min_bytes:
            return data
        side *= 2


def bomb_header_png(width: int = 5000, height: int = 5000) -> bytes:
    """A tiny but valid PNG declaring huge dimensions (decompression-bomb guard)."""

    def chunk(kind: bytes, body: bytes) -> bytes:
        return (
            struct.pack(">I", len(body))
            + kind
            + body
            + struct.pack(">I", zlib.crc32(kind + body) & 0xFFFFFFFF)
        )

    header = struct.pack(">IIBBBBB", width, height, 8, 0, 0, 0, 0)
    # One compressed empty row is enough for the header to parse; decoding would fail later.
    pixels = zlib.compress(b"\x00" * (width + 1))
    return (
        b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", pixels) + chunk(b"IEND", b"")
    )


def renamed_text() -> bytes:
    """A text file the client would send as ``fake.png``."""
    return b"this is not an image\n"


def svg_logo() -> bytes:
    """A minimal SVG, refused because it can carry script."""
    return (
        b'<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10">'
        b'<script>alert(1)</script><rect width="10" height="10"/></svg>'
    )
