"""App icon from the approved drawings (docs/references/icon, 2026-12-02): flame-note on hearth stones.

16–48 px use the simplified drawing (hearth-icon-small.svg), 64 px and up the full one. The drawings are
tall (580×950): each size is centred on a transparent square. Writes desktop/build/icon.svg (full drawing),
icon.png (512), icon.ico (16–256) and icons/<size>.png (hicolor sizes for Linux).

    uv run --with cairosvg --with pillow python desktop/scripts/build-icons.py
(ImageMagick's MSVG renders these paths wrongly — use cairosvg.)
"""

from __future__ import annotations

import io
import shutil
from pathlib import Path

import cairosvg
from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
SRC = ROOT / "docs/references/icon"
OUT = ROOT / "desktop/build"
SMALL_MAX = 48
SIZES = [16, 24, 32, 48, 64, 128, 256, 512]
ICO = [16, 24, 32, 48, 64, 128, 256]


def render(svg: Path, size: int) -> Image.Image:
    # the drawing fills ~94 % of the square's height; width follows the 580:950 aspect
    h = round(size * 0.94)
    w = round(h * 580 / 950)
    png = cairosvg.svg2png(url=str(svg), output_width=w * 4, output_height=h * 4)  # supersample, then shrink
    art = Image.open(io.BytesIO(png)).convert("RGBA").resize((w, h), Image.Resampling.LANCZOS)
    sq = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    sq.alpha_composite(art, ((size - w) // 2, (size - h) // 2))
    return sq


def main() -> None:
    (OUT / "icons").mkdir(parents=True, exist_ok=True)
    imgs = {}
    for s in SIZES:
        src = SRC / ("hearth-icon-small.svg" if s <= SMALL_MAX else "hearth-logo-full.svg")
        imgs[s] = render(src, s)
        imgs[s].save(OUT / "icons" / f"{s}.png", optimize=True)
    imgs[512].save(OUT / "icon.png", optimize=True)
    # .ico: every size drawn separately (Pillow would otherwise downscale the largest one)
    imgs[256].save(OUT / "icon.ico", sizes=[(s, s) for s in ICO], append_images=[imgs[s] for s in ICO if s != 256])
    shutil.copy(SRC / "hearth-logo-full.svg", OUT / "icon.svg")
    print("ok:", ", ".join(f"{s}px" for s in SIZES), "+ icon.ico")


if __name__ == "__main__":
    main()
