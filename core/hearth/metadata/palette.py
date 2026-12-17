"""Dominant colours of a cover (median-cut via Pillow), ordered by population, vivid colours first. A dark or grey
cover with a small bright spot (≥ 1 %) keeps that spot's colour last: the theme takes it for the accent (2026-12-12:
«Cry Baby Club», «Зашей» played grey or in the system blue). Shades of one colour count together (_families)."""

from __future__ import annotations

import colorsys
import io

PALETTES_V = 3  # raise when the colours come out differently: every device makes them again once (genres.recolour_covers)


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
    scored = _families(scored)
    scored.sort(reverse=True)
    out: list[str] = []
    picked: list[tuple[int, int, int]] = []
    for _, rgb in scored:
        if all(sum((a - b) ** 2 for a, b in zip(rgb, p, strict=True)) > 900 for p in picked):
            picked.append(rgb)
            out.append("#{:02x}{:02x}{:02x}".format(*rgb))
        if len(out) >= n:
            break
    if not any(_chroma(_rgb(h)) >= LOUD for h in out) and (spot := _spot(img)) is not None:
        out = [*out[: n - 1], spot]
    return out


FAMILY_HUE = 0.08  # ≈ 30°: shades of one colour
FAMILY_SAT = 0.15
FAMILY_CHROMA = 0.12  # a greyish shadow is no shade of a colour
KIN = 1.0  # the liveliest shade of a colour carries its other shades' weight


def _families(scored: list[tuple[float, tuple[int, int, int]]]) -> list[tuple[float, tuple[int, int, int]]]:
    """A colour spread over several shades is as much «the cover's colour» as one big patch (2026-12-12: drowsyy
    «nwb+» is pink-violet in three shades, each smaller than one dark-blue shadow, and played blue). Shades of one
    hue form a family; a family ranks by all its shades, and its liveliest shade stands for it (not its darkest,
    most common one). Greys are no family."""
    info = []
    for _w, rgb in scored:
        h, light, sat = colorsys.rgb_to_hls(*(x / 255 for x in rgb))
        live = sat >= FAMILY_SAT and _chroma(rgb) >= FAMILY_CHROMA
        info.append((h, sat * (1 - abs(light - 0.5) * 1.6) * _chroma(rgb), live))
    out = []
    for i, (w, rgb) in enumerate(scored):
        h, vivid, live = info[i]
        if not live:
            out.append((w, rgb))
            continue
        kin = [j for j, (h2, _v, l2) in enumerate(info) if l2 and min(abs(h - h2), 1 - abs(h - h2)) <= FAMILY_HUE]
        family = sum(scored[j][0] for j in kin)
        best = max(kin, key=lambda j: (info[j][1], scored[j][0]))
        out.append((w + KIN * (family - w) if best == i else w, rgb))
    return out


LOUD = 0.2  # HSL chroma (0..1) the theme already reads as a colour
SPOT = 0.3  # a pixel this colourful counts towards a spot
SPOT_SHARE = 0.01


def _rgb(h: str) -> tuple[int, int, int]:
    return int(h[1:3], 16), int(h[3:5], 16), int(h[5:7], 16)


def _chroma(rgb: tuple[int, int, int]) -> float:
    return (max(rgb) - min(rgb)) / 255


def _spot(img) -> str | None:
    """The most common colour among the cover's colourful pixels, if they are ≥ 1 % of it."""
    from PIL import Image

    px = list(img.get_flattened_data() if hasattr(img, "get_flattened_data") else img.getdata())
    loud = [p for p in px if _chroma(p) >= SPOT and max(p) >= 70]
    if not px or len(loud) < len(px) * SPOT_SHARE:
        return None
    im = Image.new("RGB", (len(loud), 1))
    im.putdata(loud)
    q = im.quantize(colors=4, method=Image.Quantize.MEDIANCUT)
    pal = q.getpalette() or []
    _, idx = max(q.getcolors() or [(0, 0)])
    return "#{:02x}{:02x}{:02x}".format(*pal[idx * 3: idx * 3 + 3])
