"""Image preparation for engrave-image passes (from job_laser's image branch).

Pixel grid, same as the old app: rows are `pxsize` apart and pixels along a row are
`pxsize / 2` wide ("2x horizontal resolution"), so an image placed `width` x
`height` mm becomes int(width / (pxsize/2)) x int(height / pxsize) pixels.

Vertical rasters swap the roles: lines are image columns `pxsize` apart and pixels
along a column are `pxsize / 2` tall. The prepared image is transposed so that
"rows" are always the raster lines, in travel order (top to bottom for vertical).
"""

from __future__ import annotations

import base64
import binascii
import io
from dataclasses import dataclass

from PIL import Image, UnidentifiedImageError

# Pillow would otherwise refuse large images as a "decompression bomb"; our sizes
# are bounded by the bed (1220 mm / 0.05 mm = 24400 px wide) so allow that much.
_MAX_PIXELS = 400_000_000


class ImageDecodeError(ValueError):
    pass


@dataclass(frozen=True)
class RasterImage:
    px_w: int
    px_h: int
    pixels: bytes  # row-major grayscale, 0 = black = full power

    def row(self, i: int) -> bytes:
        return self.pixels[i * self.px_w:(i + 1) * self.px_w]


def _count(length: float, step: float) -> int:
    # The old code used int(length/step), which turns 0.3/0.1 = 2.999... into 2.
    # A tiny epsilon keeps exact multiples exact without changing any other value.
    return int(length / step + 1e-9)


def decode_data_url(data: str) -> Image.Image:
    """Decode a data:image/...;base64,... URL.

    The old code sliced off a fixed 22 characters, which only works for
    "data:image/png;base64,"; we split on the comma so JPEG/GIF/WebP work too.
    """
    header, _, payload = data.partition(",")
    if not header.startswith("data:image/") or ";base64" not in header:
        raise ImageDecodeError("image data must be a base64 data:image/... URL")
    try:
        raw = base64.b64decode(payload, validate=False)
    except (binascii.Error, ValueError) as e:
        raise ImageDecodeError(f"image data is not valid base64 ({e})") from e
    Image.MAX_IMAGE_PIXELS = _MAX_PIXELS
    try:
        img = Image.open(io.BytesIO(raw))
        img.load()
    except (UnidentifiedImageError, OSError, Image.DecompressionBombError) as e:
        raise ImageDecodeError(f"could not read image ({e})") from e
    return img


def prepare_image(img: Image.Image, width_mm: float, height_mm: float, pxsize: float,
                  vertical: bool = False, along_px: float | None = None) -> RasterImage:
    """Composite alpha on white, resize to the raster grid, convert to grayscale.

    For images without alpha this is the old order (resize BICUBIC, then "L").
    With alpha we composite on white *before* resizing so transparent pixels'
    hidden colours can't bleed into edges (the old code resized RGBA first).
    """
    if vertical:  # columns are the lines: double resolution along y instead of x
        # along_px: the pixel length the firmware really burns on a Y line (see compile.py)
        # nearest count (not floor): the burned pixel length differs a little from pxsize/2,
        # and rounding keeps the image within half a pixel of its size
        px_w = _count(width_mm, pxsize)
        px_h = int(round(height_mm / along_px)) if along_px else _count(height_mm, pxsize / 2.0)
        along, lines = px_h, px_w
    else:
        px_w, px_h = _count(width_mm, pxsize / 2.0), _count(height_mm, pxsize)
        along, lines = px_w, px_h
    if along < 3 or lines < 1:
        raise ImageDecodeError(
            f"image is too small ({width_mm:g} x {height_mm:g} mm) for pxsize {pxsize:g} mm")
    if img.mode in ("RGBA", "LA", "PA") or (img.mode == "P" and "transparency" in img.info):
        rgba = img.convert("RGBA")
        bg = Image.new("RGBA", rgba.size, (255, 255, 255, 255))
        img = Image.alpha_composite(bg, rgba).convert("RGB")
    elif img.mode not in ("L", "RGB"):
        # palette / 1-bit / CMYK / 16-bit: resize in a continuous-tone mode
        img = img.convert("RGB")
    img = img.resize((px_w, px_h), resample=Image.Resampling.BICUBIC)
    img = img.convert("L")
    if vertical:  # column i becomes row i, top pixel first
        img = img.transpose(Image.Transpose.TRANSPOSE)
    return RasterImage(along, lines, img.tobytes())
