import subprocess
from pathlib import Path

import pytest

from hearth.config import Config
from hearth.context import App


@pytest.fixture
def app(tmp_path: Path) -> App:
    return App(Config(data_dir=tmp_path / "data"))


def make_mp3(path: Path, title: str, artist: str, album: str = "", freq: int = 440, secs: int = 3,
             track: int | None = None) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    meta = ["-metadata", f"title={title}", "-metadata", f"artist={artist}"]
    if album:
        meta += ["-metadata", f"album={album}"]
    if track:
        meta += ["-metadata", f"track={track}"]
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", f"sine=frequency={freq}:duration={secs}",
                    "-c:a", "libmp3lame", "-b:a", "128k", *meta, str(path)], check=True)
    return path


@pytest.fixture(autouse=True)
def no_genius_lyrics(monkeypatch):
    """The ingest asks Genius for a text LRCLIB lacks (2026-12-22): never over the network in tests."""
    monkeypatch.setattr("hearth.ingest.pipeline.Ingest._genius_text", lambda self, canon: "")
    monkeypatch.setattr("hearth.ingest.pipeline.Ingest._genius_cover", lambda self, canon: None)
