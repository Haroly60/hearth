"""Dominant colours of a cover (median-cut via Pillow), ordered by population, vivid colours first."""

from __future__ import annotations

import colorsys
import io


def extract_palette(data: bytes, n: int = 6) -> list[str]:
    from PIL import Image  # lazy

    img = Image.open(io.BytesIO(data))
    img.draft("RGB", (160, 160))  # JPEG: decode at 1/2..1/8 scale instead of full size
    img = img.convert("RGB")
    img.thumbnail((160, 160))
    q = img.quantize(colors=16, method=Image.Quantize.MEDIANCUT)
    pal = q.getpalette() or []
    counts = sorted(q.getcolors() or [], reverse=True)
    total = sum(c for c, _ in counts) or 1
    scored = []
    for count, idx in counts:
        r, g, b = pal[idx * 3: idx * 3 + 3]
        _h, light, sat = colorsys.rgb_to_hls(r / 255, g / 255, b / 255)
        # prefer populous, saturated, mid-light colours; keep near-greys but rank them lower
        vivid = sat * (1 - abs(light - 0.5) * 1.6)
        scored.append((count / total * (0.35 + vivid), (r, g, b)))
    scored.sort(reverse=True)
    out: list[str] = []
    picked: list[tuple[int, int, int]] = []
    for _, rgb in scored:
        if all(sum((a - b) ** 2 for a, b in zip(rgb, p, strict=True)) > 900 for p in picked):
            picked.append(rgb)
            out.append("#{:02x}{:02x}{:02x}".format(*rgb))
        if len(out) >= n:
            break
    return out
