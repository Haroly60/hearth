"""Soulseek through slskd's REST API (runs on the hub). Best source for original album versions,
including FLAC / 320. Needs slskd_url + slskd_api_key in config; otherwise the source is skipped."""

from __future__ import annotations

import shutil
import time
from pathlib import Path, PureWindowsPath

import httpx

from ...metadata.normalize import norm
from ..canon import Canon
from .base import AudioCandidate, Source

LOSSLESS = {"flac", "alac", "wav", "aiff", "ape", "wv"}
AUDIO = LOSSLESS | {"mp3", "m4a", "aac", "ogg", "opus"}


class Slskd(Source):
    name = "soulseek"

    def __init__(self, url: str, api_key: str, downloads_dir: str, client: httpx.Client | None = None,
                 search_timeout_s: float = 25, poll_s: float = 1.5):
        self.url = url.rstrip("/")
        self.downloads_dir = Path(downloads_dir) if downloads_dir else None
        self.http = client or httpx.Client(timeout=20, headers={"X-API-Key": api_key})
        self.search_timeout_s = search_timeout_s
        self.poll_s = poll_s

    def available(self) -> bool:
        if not self.url:
            return False
        try:
            return self.http.get(f"{self.url}/api/v0/application").status_code == 200
        except httpx.HTTPError:
            return False

    def search(self, canon: Canon, limit: int = 8) -> list[AudioCandidate]:
        text = f"{canon.artists[0] if canon.artists else ''} {canon.search_title}".strip()
        r = self.http.post(f"{self.url}/api/v0/searches", json={"searchText": text, "fileLimit": 200})
        r.raise_for_status()
        sid = r.json()["id"]
        deadline = time.monotonic() + self.search_timeout_s
        state = {}
        while time.monotonic() < deadline:
            state = self.http.get(f"{self.url}/api/v0/searches/{sid}").json()
            if state.get("isComplete") or "Completed" in str(state.get("state", "")):
                break
            time.sleep(self.poll_s)
        responses = self.http.get(f"{self.url}/api/v0/searches/{sid}/responses").json()
        out: list[AudioCandidate] = []
        want = norm(canon.search_title)
        for resp in responses:
            user = resp.get("username", "")
            free = resp.get("hasFreeUploadSlot", False)
            for f in resp.get("files") or []:
                name = f.get("filename", "")
                ext = (f.get("extension") or name.rsplit(".", 1)[-1]).lower().lstrip(".")
                if ext not in AUDIO:
                    continue
                leaf = PureWindowsPath(name).name  # Soulseek paths use backslashes
                stem = leaf.rsplit(".", 1)[0]
                if want and want not in norm(stem):
                    continue
                parent = PureWindowsPath(name).parent.name
                out.append(AudioCandidate(
                    source="soulseek", id=f"{user}|{name}", title=stem, artists=list(canon.artists[:1]),
                    duration_ms=int(f.get("length") or 0) * 1000, ext=ext,
                    bitrate=f.get("bitRate"), lossless=ext in LOSSLESS, sample_rate=f.get("sampleRate"),
                    album=parent, extra={"username": user, "filename": name, "size": f.get("size"),
                                         "free_slot": free, "queue": resp.get("queueLength", 0)},
                ))
        # lossless first, then bitrate, then users with a free slot
        out.sort(key=lambda c: (c.lossless, c.bitrate or 0, c.extra["free_slot"]), reverse=True)
        return out[:limit]

    def download(self, cand: AudioCandidate, dest: Path, timeout_s: float = 600) -> Path:
        user, name, size = cand.extra["username"], cand.extra["filename"], cand.extra.get("size")
        r = self.http.post(f"{self.url}/api/v0/transfers/downloads/{user}", json=[{"filename": name, "size": size}])
        r.raise_for_status()
        deadline = time.monotonic() + timeout_s
        while time.monotonic() < deadline:
            data = self.http.get(f"{self.url}/api/v0/transfers/downloads/{user}").json()
            files = [f for d in data.get("directories", []) for f in d.get("files", [])]
            t = next((f for f in files if f.get("filename") == name), None)
            st = str((t or {}).get("state", ""))
            if "Succeeded" in st:
                break
            if any(x in st for x in ("Errored", "Rejected", "Cancelled", "TimedOut")):
                raise RuntimeError(f"slskd transfer failed: {st}")
            time.sleep(self.poll_s)
        else:
            raise TimeoutError("slskd download timed out")
        if not self.downloads_dir:
            raise RuntimeError("slskd_downloads_dir is not configured")
        leaf = PureWindowsPath(name).name
        found = next(iter(sorted(self.downloads_dir.rglob(leaf), key=lambda p: p.stat().st_mtime, reverse=True)), None)
        if not found:
            raise FileNotFoundError(leaf)
        dest.mkdir(parents=True, exist_ok=True)
        out = dest / leaf
        shutil.move(str(found), out)
        return out
