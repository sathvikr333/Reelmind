"""Turning an uploaded file into a safe profile picture.

The upload is never stored. It is decoded to pixels and those pixels are
written to a brand-new WebP, so whatever else was in the file (GPS position
and other metadata, scripts, a second file glued to the end) is gone.
"""

import threading
import warnings
from io import BytesIO

from fastapi import status
from PIL import Image, ImageOps

from app.errors import ApiError

MAX_UPLOAD_BYTES = 5 * 1024 * 1024
MIN_SIDE = 64
MAX_SIDE = 8000
# A 12-megapixel phone photo fits (4032 x 3024). Decoded that is ~50 MB, about
# all a 512 MB server can spare. The website crops and shrinks before it uploads,
# so bigger photos work there too.
MAX_PIXELS = 12_500_000
SIZE = 320  # stored as 320x320: sharp at 160 px on high-density screens
BACKGROUND = (18, 18, 20)  # behind transparent areas: the site is dark

# A tiny file can decode to a huge image, so decode one at a time.
_gate = threading.BoundedSemaphore(1)


def _refuse(detail: str) -> ApiError:
    return ApiError(status.HTTP_422_UNPROCESSABLE_CONTENT, detail, "bad_image")


def make_avatar(data: bytes) -> bytes:
    if len(data) > MAX_UPLOAD_BYTES:
        raise ApiError(status.HTTP_413_CONTENT_TOO_LARGE, "Pictures can be up to 5 MB.", "too_large")
    if not _gate.acquire(timeout=10):
        raise ApiError(status.HTTP_503_SERVICE_UNAVAILABLE, "The server is busy. Please try again.", "busy")
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", Image.DecompressionBombWarning)  # we check the size ourselves
            # Looks at the CONTENT: a file name or Content-Type can say anything.
            with Image.open(BytesIO(data), formats=("JPEG", "PNG", "WEBP")) as image:
                # Only the header has been read so far: check before decoding.
                width, height = image.size
                if min(width, height) < MIN_SIDE:
                    raise _refuse(f"That picture is too small: at least {MIN_SIDE} x {MIN_SIDE} pixels, please.")
                if max(width, height) > MAX_SIDE or width * height > MAX_PIXELS:
                    raise _refuse("That picture has too many pixels: 12 megapixels at most, please.")
                image.draft("RGB", (SIZE * 2, SIZE * 2))  # JPEG only: decode at a smaller scale
                ImageOps.exif_transpose(image, in_place=True)  # phones store "rotated" as metadata, which we drop
                image = ImageOps.fit(image.convert("RGBA"), (SIZE, SIZE), Image.Resampling.LANCZOS)
        flat = Image.new("RGB", (SIZE, SIZE), BACKGROUND)
        flat.paste(image, mask=image.getchannel("A"))
        out = BytesIO()
        flat.save(out, "WEBP", quality=82, method=4)
        return out.getvalue()
    except ApiError:
        raise
    except Exception as error:
        # A broken file can make Pillow fail in many ways (damaged EXIF raises
        # TypeError or struct.error). Whichever it is, the file is the problem.
        raise _refuse("That file isn't a JPEG, PNG or WebP picture we can read.") from error
    finally:
        _gate.release()
