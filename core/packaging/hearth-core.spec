# PyInstaller: the Core as one folder (onedir starts faster than onefile and needs no temp unpacking).
# Build: cd core && uv run pyinstaller packaging/hearth-core.spec --noconfirm  →  dist/hearth-core/
import importlib.util
import sys
from pathlib import Path

from PyInstaller.utils.hooks import collect_data_files, collect_submodules

root = Path(SPECPATH).parent
ytdlp = Path(importlib.util.find_spec("yt_dlp").origin).parent

# yt-dlp is shipped as sources (see entry.py), so nothing traces what it imports: the whole standard library goes
# in (a newer yt-dlp may use a module the current one does not), minus what no server needs
SKIP = {"tkinter", "turtle", "turtledemo", "idlelib", "test", "lib2to3", "ensurepip", "venv", "pydoc_data", "antigravity",
        "this", "__phello__", "_tkinter", "msilib", "nturl2path", "_pyrepl", "curses", "readline", "_curses", "_curses_panel"}
stdlib = []
for name in sorted(sys.stdlib_module_names):
    if name in SKIP or name.startswith("_test"):
        continue
    spec = importlib.util.find_spec(name) if name not in sys.builtin_module_names else None
    if spec is None and name not in sys.builtin_module_names:
        continue
    stdlib += collect_submodules(name, filter=lambda m: ".test" not in m and ".tests" not in m) if spec and spec.submodule_search_locations else [name]

hidden = (stdlib + (collect_submodules("dbus_fast") if sys.platform == "linux" else []) + collect_submodules("hearth") + collect_submodules("uvicorn") + collect_submodules("websockets")
          + ["certifi", "mutagen", "sqlite3", "logging.config", "email.mime.multipart"])

a = Analysis(
    [str(root / "packaging" / "entry.py")],
    pathex=[str(root)],
    hiddenimports=hidden,
    datas=[
        (str(root / "hearth" / "db" / "migrations"), "hearth/db/migrations"),  # alembic reads them as files
        (str(ytdlp), "pylib/yt_dlp"),  # plain sources: replaceable by a newer download
        *collect_data_files("certifi"),
        (str(root / "hearth" / "recs" / "sound_prior.json"), "hearth/recs"),
    ],
    excludes=["yt_dlp", "tkinter", "pytest", "IPython", "matplotlib"],
    noarchive=False,
)
pyz = PYZ(a.pure)
exe = EXE(pyz, a.scripts, [], exclude_binaries=True, name="hearth-core", console=True, upx=False)
coll = COLLECT(exe, a.binaries, a.datas, name="hearth-core", upx=False)
