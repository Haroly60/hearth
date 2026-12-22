"""Content-addressed cover store: covers/<aa>/<sha256>.<ext>."""

from __future__ import annotations

import hashlib
import io

from sqlalchemy.orm import Session

from ..db.models import Cover
from ..db.ops import Writer, publish
from ..metadata.palette import extract_palette

SMALL_PX = 640


def small_jpeg(data: bytes) -> bytes | None:
    """For pictures of a reserve source: they come as PNGs of 1–2 MB, the player never shows a cover full screen."""
    from PIL import Image

    try:
        img = Image.open(io.BytesIO(data)).convert("RGB")
    except Exception:
        return None
    img.thumbnail((SMALL_PX, SMALL_PX), Image.Resampling.LANCZOS)
    out = io.BytesIO()
    img.save(out, "JPEG", quality=85)
    return out.getvalue()


def store_cover(s: Session, w: Writer, covers_dir, data: bytes, source: str) -> Cover | None:
    from PIL import Image  # lazy: Pillow only once a cover is actually stored

    try:
        img = Image.open(io.BytesIO(data))
        img.load()
    except Exception:
        return None
    h = hashlib.sha256(data).hexdigest()
    existing = s.get(Cover, h)
    if existing is not None:
        publish(w, existing)  # it may have come from the «Поток» cache (local)
        return existing
    ext = {"JPEG": "jpg", "PNG": "png", "WEBP": "webp"}.get(img.format or "", "jpg")
    rel = f"{h[:2]}/{h}.{ext}"
    path = covers_dir / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    if not path.exists():
        path.write_bytes(data)
    try:
        palette = extract_palette(data)
    except Exception:
        palette = None
    return w.create(Cover, hash=h, width=img.width, height=img.height, source=source, path_rel=rel,
                    palette_json=palette)
