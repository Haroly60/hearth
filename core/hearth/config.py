"""Runtime configuration. Each device has its own data dir and library root."""

from __future__ import annotations

import os
import platform
from dataclasses import asdict, dataclass, field
from pathlib import Path

from .textio import read_json, write_json


def _default_data_dir() -> Path:
    if env := os.environ.get("HEARTH_DATA"):
        return Path(env).expanduser()
    if os.name == "nt":
        return Path(os.environ.get("LOCALAPPDATA", Path.home())) / "Hearth"
    return Path(os.environ.get("XDG_DATA_HOME", Path.home() / ".local/share")) / "hearth"


@dataclass
class Config:
    data_dir: Path = field(default_factory=_default_data_dir)
    role: str = "node"  # "hub" | "node"
    host: str = "127.0.0.1"
    port: int = 47800
    # hub: the sync listener for other devices (LAN / Tailscale); token-authenticated
    sync_host: str = "0.0.0.0"
    sync_port: int = 47801
    library_root: Path | None = None
    # How files from an import source get into the library root: "link" (hardlink, falls back to copy) | "copy"
    import_mode: str = "link"
    user_name: str = "me"
    device_name: str = field(default_factory=lambda: platform.node() or "pc")
    acoustid_key: str = ""  # or $HEARTH_ACOUSTID_KEY; optional
    # optional: the user's own Genius «Client Access Token» → the official api.genius.com (owner 2026-12-21: the site's
    # JSON answers 403 «not a robot» on some networks); never sent anywhere else, never synced
    genius_token: str = ""
    fpcalc_path: str = ""  # optional; falls back to PATH, bundled fpcalc, then ffmpeg's chromaprint muxer
    user_agent: str = "Hearth/0.1 ( personal music player; https://github.com/hearth-player )"
    # ingest sources (SPEC §6.3)
    slskd_url: str = ""  # e.g. http://127.0.0.1:5030 ; empty = Soulseek source disabled
    slskd_api_key: str = ""
    slskd_downloads_dir: str = ""  # where slskd puts finished files (shared with this machine)
    youtube_enabled: bool = True
    soundcloud_enabled: bool = True
    # old MP3 mirrors (hitparad.fm): a fallback for songs whose words get muted, or found nowhere else
    mirrors_enabled: bool = True
    # «Слушать целиком»: the original was not found, only a censored / worse version — ask | play | skip
    listen_fallback: str = "ask"
    # the owner's testers: «Не та версия» also writes down what was tried (complaints.report)
    beta_tester: bool = False
    keep_playing: bool = True  # the window closed while music plays: it plays on (player/desk.py)
    keep_sound: bool = False  # the sound device stays open for a minute after a pause: Bluetooth headphones do not fall asleep
    global_keys: bool = False  # Ctrl+Alt+← / → / Space work over any program (player/desk_windows.py)
    keep_told: bool = False  # and the user was told so
    # the beta report was saved up to this moment (ms): the next one carries only what happened since
    report_saved_at: int = 0
    palettes_v: int = 0  # covers recoloured by metadata.palette (PALETTES_V there)
    match_threshold: float = 0.8
    review_threshold: float = 0.5
    # «Поток» cache (new tracks heard before they are added): hard limits, LRU
    flow_cache_tracks: int = 20
    flow_cache_mb: int = 150
    # synced lyrics: when LRCLIB has none, also ask NetEase (unofficial API; once per track, result cached)
    lyrics_extra_sources: bool = True
    # real artist photos from Deezer (on demand, cached on disk); off = avatar from the artist's covers
    artist_photos: bool = False
    artist_photo_source: str = "genius"  # "genius" | "deezer": which one first, the other when it has none
    # exchange with friends (friends.py): on = take and give, off = neither
    friends_enabled: bool = False
    friends_limit_kb: int = 2048  # upload speed outside the local network, KB/s; 0 = no limit
    friends_battery_pause: bool = True
    friends_cpu_pause: bool = False
    friends_cpu_pct: int = 80

    @property
    def db_path(self) -> Path:
        return self.data_dir / "hearth.db"

    @property
    def lib_root(self) -> Path:
        return self.library_root or (self.data_dir / "library")

    @property
    def covers_dir(self) -> Path:
        return self.data_dir / "covers"

    @property
    def inbox_dir(self) -> Path:
        """«Входящие»: drop files here manually; they go through the same pipeline."""
        return self.data_dir / "inbox"

    @property
    def staging_dir(self) -> Path:
        return self.data_dir / "staging"

    @property
    def cache_dir(self) -> Path:
        return self.data_dir / "cache"

    @property
    def flow_cache_dir(self) -> Path:
        return self.cache_dir / "flow"

    def ensure_dirs(self) -> None:
        for p in (self.data_dir, self.lib_root, self.covers_dir, self.cache_dir, self.inbox_dir, self.staging_dir):
            p.mkdir(parents=True, exist_ok=True)

    @classmethod
    def load(cls, data_dir: Path | None = None) -> Config:
        cfg = cls(data_dir=data_dir) if data_dir else cls()
        path = cfg.data_dir / "config.json"
        if path.exists():
            raw = read_json(path)
            for k, v in raw.items():
                if k in ("data_dir",):
                    continue
                if hasattr(cfg, k):
                    setattr(cfg, k, Path(v).expanduser() if k == "library_root" and v else v)
        return cfg

    def save(self) -> None:
        self.ensure_dirs()
        d = {k: (str(v) if isinstance(v, Path) else v) for k, v in asdict(self).items() if k != "data_dir"}
        write_json(self.data_dir / "config.json", d, indent=2)
