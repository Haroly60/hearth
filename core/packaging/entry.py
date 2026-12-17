"""Entry of the packaged Core (PyInstaller): `hearth-core serve …`.

yt-dlp is not frozen into the archive but shipped as plain sources (pylib/), so a newer one Core downloaded
(hearth/ytdlp_addon.py) can take its place: YouTube breaks old yt-dlp versions within weeks."""

import sys
from pathlib import Path

base = Path(getattr(sys, "_MEIPASS", Path(__file__).parent))
sys.path.insert(0, str(base / "pylib"))

from hearth import ytdlp_addon  # noqa: E402

if sys.argv[1:2] == ["ytdlp-check"]:  # a downloaded yt-dlp is tried here before it is used
    sys.exit(ytdlp_addon.check(sys.argv[2]))
ytdlp_addon.activate()

from hearth.cli import main  # noqa: E402

main()
