"""Image files. Stored once by content hash and never modified."""

import hashlib
import io
import os
import sqlite3
import tempfile
import warnings
from pathlib import Path

from PIL import Image, ImageOps

from .db import now
from .errors import invalid, not_found

MIME = {"JPEG": "image/jpeg", "PNG": "image/png", "WEBP": "image/webp"}
MAX_BYTES = 20 * 1024 * 1024
MAX_PIXELS = 50_000_000
THUMB_SIZE = 480


class AssetStore:
    def __init__(self, root: Path):
        self.root = root

    def path(self, asset_id: str) -> Path:
        return self.root / asset_id[:2] / asset_id

    def _thumb_path(self, asset_id: str) -> Path:
        return self.root / asset_id[:2] / f"{asset_id}.thumb.webp"

    def save(self, con: sqlite3.Connection, data: bytes) -> str:
        """Validate by decoding, write the original bytes, and record the asset."""
        if not data:
            raise invalid("empty_file", "The file is empty.")
        if len(data) > MAX_BYTES:
            raise invalid("file_too_large", f"Images can be up to {MAX_BYTES // 1024 // 1024} MB.")
        try:
            with warnings.catch_warnings():
                warnings.simplefilter("ignore", Image.DecompressionBombWarning)
                # Restricting formats keeps Pillow's other parsers away from uploads.
                image = Image.open(io.BytesIO(data), formats=list(MIME))
            width, height = image.size
            if width * height > MAX_PIXELS:
                raise invalid("image_too_large", "The image has too many pixels (50 MP maximum).")
            mime = MIME[image.format]
            image.load()
            thumb = ImageOps.exif_transpose(image)
            thumb.thumbnail((THUMB_SIZE, THUMB_SIZE))
            if thumb.mode not in ("RGB", "RGBA"):
                thumb = thumb.convert("RGBA" if "transparency" in thumb.info else "RGB")
            buffer = io.BytesIO()
            thumb.save(buffer, "WEBP", quality=82)
        except (OSError, SyntaxError, ValueError, Image.DecompressionBombError):
            raise invalid("bad_image", "Choose a valid PNG, JPG or WebP image.") from None

        asset_id = hashlib.sha256(data).hexdigest()
        # Files first, row second: a crash can leave an unused file, never a missing one.
        self._write(self.path(asset_id), data)
        self._write(self._thumb_path(asset_id), buffer.getvalue())
        con.execute(
            "INSERT OR IGNORE INTO asset VALUES (?,?,?,?,?,?)",
            (asset_id, mime, width, height, len(data), now()),
        )
        return asset_id

    @staticmethod
    def _write(path: Path, data: bytes) -> None:
        if path.exists():
            return
        path.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp = tempfile.mkstemp(dir=path.parent)
        try:
            with os.fdopen(fd, "wb") as file:
                file.write(data)
            os.replace(tmp, path)
        except BaseException:
            Path(tmp).unlink(missing_ok=True)
            raise

    def file(self, con: sqlite3.Connection, asset_id: str, thumb: bool) -> tuple[Path, str]:
        row = con.execute("SELECT mime FROM asset WHERE id=?", (asset_id,)).fetchone()
        path = self._thumb_path(asset_id) if thumb else self.path(asset_id)
        if not row or not path.is_file():
            raise not_found("Image")
        return path, "image/webp" if thumb else row["mime"]
