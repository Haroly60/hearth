"""Import enrichment (SPEC §5 steps 3-7): match each track to a canonical recording, then pull ISRC,
explicit flag, MBID, cover, synced lyrics. Low-confidence matches go to the review queue, never silently
into the library metadata."""

from __future__ import annotations

import json
import re
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from pathlib import Path

from sqlalchemy import select

from ..context import App
from ..db.models import Album, Cover, File, Lyrics, Track
from ..library.covers import store_cover
from ..library.credits import left_out
from ..library.dedup import _title_key, canon_artists
from ..library.scanner import ALBUM_LOCK, find_or_create_album
from ..library.tags import clean_title, strip_artist_prefix
from .fingerprint import FP, MATCH_SIM, MISMATCH_SIM, FingerprintService, correlate
from .http import ApiClient
from .normalize import artist_coverage, artist_sim, title_sim, version_markers
from .sources import Candidate, Deezer, ITunes, LrcLib, MusicBrainz, NetEase

MARKER_TO_VERSION = {
    "clean": "clean", "edited": "clean", "censored": "clean", "radio edit": "radio_edit", "live": "live",
    "remix": "remix", "sped up": "sped_up", "speed up": "sped_up", "slowed": "slowed", "super slowed": "slowed",
    "ultra slowed": "slowed", "nightcore": "sped_up", "instrumental": "instrumental", "acapella": "acapella",
    "a cappella": "acapella", "cover": "cover", "karaoke": "instrumental", "минус": "instrumental",
    "минусовка": "instrumental", "инструментал": "instrumental", "караоке": "instrumental", "без слов": "instrumental",
    "минус с бэками": "instrumental", "minus": "instrumental", "extended": "extended",
}


@dataclass
class Scored:
    cand: Candidate
    score: float
    reasons: list[str] = field(default_factory=list)
    heard: bool = False  # the audio itself confirmed it (AcoustID or the store's preview)


def score_candidate(title: str, artists: list[str], duration_ms: int, c: Candidate) -> Scored:
    reasons: list[str] = []
    ts = title_sim(title, c.title)
    primary = max((artist_sim(artists[0], a) for a in c.artists), default=0) if artists else 0
    cov = artist_coverage(artists, c.artists)
    diff = abs(duration_ms - c.duration_ms) / 1000 if c.duration_ms else 99
    if diff <= 2:
        ds = 1.0
    elif diff <= 5:
        ds = 0.75
        reasons.append(f"длительность отличается на {diff:.0f} с")
    elif diff <= 10:
        ds = 0.4
        reasons.append(f"длительность отличается на {diff:.0f} с")
    else:
        ds = 0.0
        reasons.append(f"длительность отличается на {diff:.0f} с")
    if ts < 0.85:
        reasons.append(f"название похоже на {ts:.0%}")
    if primary < 0.85:
        reasons.append(f"исполнитель похож на {primary:.0%}")
    if cov < 1:
        reasons.append("не все исполнители совпали")
    score = 0.42 * ts + 0.33 * primary + 0.10 * cov + 0.15 * ds
    unexpected = version_markers(c.title) - version_markers(title)
    if unexpected:
        score -= 0.35
        reasons.append("маркер версии: " + ", ".join(sorted(unexpected)))
    if ts < 0.6 or primary < 0.6:
        score = min(score, 0.45)
    return Scored(c, max(0.0, min(1.0, score)), reasons)


FAR_S = 10


def other_release(dur_ms: int, own_album: str | None, c: Candidate, heard: bool, isrc: str | None = None) -> bool:
    """Same name, but a length > 10 s off and another release: likely another song of that name (2026-12-12:
    WENARO «+INFINITY+», 85 s single, became «Infinity» 44neverluv & WENARO, 132 s, album «emo»). The text alone
    does not take it; the audio, the file's own ISRC or the same album do (a shorter file of the same album
    track stays matched)."""
    from ..library.dedup import album_key

    if heard or (isrc and c.isrc == isrc) or not c.duration_ms or abs(dur_ms - c.duration_ms) <= FAR_S * 1000:
        return False
    return bool(c.album) and album_key(c.album) != album_key(own_album or "")


@dataclass
class MatchReport:
    auto: int = 0
    review: int = 0
    unmatched: int = 0
    errors: list[tuple[str, str]] = field(default_factory=list)


class Matcher:
    def __init__(self, app: App):
        self.app = app
        self.api = ApiClient(app.db, app.cfg.user_agent)
        self.deezer = Deezer(self.api)
        self.itunes = ITunes(self.api)
        self.mb = MusicBrainz(self.api)
        self.lrclib = LrcLib(self.api)
        self.fps = FingerprintService(app, self.api)

    # -- candidate search ------------------------------------------------
    def best(self, title: str, artists: list[str], duration_ms: int, isrc: str | None,
             audio: tuple[str, Path] | None = None) -> Scored | None:
        top = self._best_text(title, artists, duration_ms, isrc)
        if top is not None and audio is not None:
            top = self.fingerprint_check([top], audio) or top
        return top

    def _best_text(self, title: str, artists: list[str], duration_ms: int, isrc: str | None) -> Scored | None:
        if isrc:
            c = self.deezer.by_isrc(isrc)
            if c:
                sc = score_candidate(title, artists, duration_ms, c)
                sc.score = min(1.0, sc.score + 0.25)  # ISRC from the file's own tags: strong +
                if sc.score >= 0.8:
                    return sc
        artist = artists[0] if artists else ""
        scored = [score_candidate(title, artists, duration_ms, c) for c in self.deezer.search(artist, title)]
        scored.sort(key=lambda s: s.score, reverse=True)
        # refine top few with full track info (contributors, isrc)
        refined = []
        for s in scored[:3]:
            full = self.deezer.track(s.cand.source_id)
            refined.append(score_candidate(title, artists, duration_ms, full) if full else s)
        refined.sort(key=lambda s: s.score, reverse=True)
        top = refined[0] if refined else None
        if top is None or top.score < self.app.cfg.review_threshold:
            for country in ("US", "RU"):
                it = [score_candidate(title, artists, duration_ms, c) for c in self.itunes.search(artist, title, country)]
                it.sort(key=lambda s: s.score, reverse=True)
                if it and (top is None or it[0].score > top.score):
                    top = it[0]
                if top and top.score >= self.app.cfg.match_threshold:
                    break
        return top

    def fingerprint_check(self, cands: list[Scored], audio: tuple[str, Path]) -> Scored | None:
        """Optional audio evidence. AcoustID confirmation: strong +. Otherwise compare our fingerprint with
        the candidate's 30 s preview: match +, clear mismatch -. No tool/key/answer: unchanged."""
        file_hash, path = audio
        try:
            local: FP | None = self.fps.local(file_hash, path)
        except Exception:
            local = None
        if local is None:
            return None
        recs = self.fps.acoustid(local)
        for sc in cands:
            c = sc.cand
            confirmed = next((r for r in recs if r.get("title") and title_sim(r["title"], c.title) >= 0.85
                              and artist_coverage(c.artists[:1], r.get("artists") or [], 0.8) == 1), None)
            if confirmed:
                sc.score = min(1.0, sc.score + 0.2)
                sc.reasons.append("AcoustID подтверждает запись")
                sc.heard = True
                sc.cand.raw["acoustid"] = confirmed.get("acoustid")
                continue
            if not c.preview or not (0.4 <= sc.score < 0.95):
                continue
            pf = self.fps.preview(f"{c.source}:{c.source_id}", c.preview)
            if pf is None:
                continue
            sim, _ = correlate(local.raw, pf.raw)
            if sim >= MATCH_SIM:
                # same audio as the store's recording: worth at least a human look ("Проверить"),
                # but auto-accept still needs the text to agree
                sc.score = min(1.0, max(sc.score + 0.2, self.app.cfg.review_threshold + 0.1))
                sc.reasons.append(f"отпечаток совпал с превью ({sim:.2f})")
                sc.heard = True
            elif sim < MISMATCH_SIM:
                sc.score = max(0.0, sc.score - 0.3)
                sc.reasons.append(f"отпечаток не совпал с превью ({sim:.2f}): другая версия?")
        return max(cands, key=lambda x: x.score)

    # -- per track ---------------------------------------------------------
    def match_track(self, track_id: str, report: MatchReport) -> None:
        with self.app.db.session() as s:
            t = s.get(Track, track_id)
            title, artists, dur, isrc = t.title, list(t.artists_json), t.duration_ms, t.isrc
            f = s.get(File, t.file_hash)
            audio = (f.sha256_audio, self.app.cfg.lib_root / f.path_rel) if f else None
            own_album = (s.get(Album, t.album_id).title if t.album_id else None) or t.title
        # tracks imported before a tag-cleanup improvement still benefit: clean the query, not the row
        title, feats = clean_title(strip_artist_prefix(title, artists))
        artists += [f for f in feats if f.lower() not in {a.lower() for a in artists}]
        best = self.best(title or t.title, artists, dur, isrc, audio)
        cfg = self.app.cfg
        with ALBUM_LOCK, self.app.db.session() as s:
            w = self.app.writer(s)
            t = s.get(Track, track_id)
            if best is None or best.score < cfg.review_threshold:
                w.update(t, match_status="unmatched", match_confidence=best.score if best else 0.0,
                         match_note=json.dumps({"reasons": best.reasons if best else ["ничего не найдено"]},
                                               ensure_ascii=False))
                report.unmatched += 1
                return
            c = best.cand
            proposal = {"source": c.source, "id": c.source_id, "title": c.title, "artists": c.artists,
                        "album": c.album, "duration_ms": c.duration_ms, "isrc": c.isrc, "explicit": c.explicit,
                        "cover_url": c.cover_url, "reasons": best.reasons}
            if best.score >= cfg.match_threshold and other_release(dur, own_album, best.cand, best.heard, isrc):
                best.score = cfg.match_threshold - 0.01
                best.reasons.append(f"другой релиз: «{c.album}», у файла «{own_album}»")
                proposal["reasons"] = best.reasons
            if best.score < cfg.match_threshold:
                w.update(t, match_status="review", match_confidence=best.score,
                         match_note=json.dumps(proposal, ensure_ascii=False))
                report.review += 1
                return
            self.apply_candidate(s, w, t, c, best.score, proposal)
            report.auto += 1
        self.enrich(track_id)

    def apply_candidate(self, s, w, t: Track, c: Candidate, score: float, proposal: dict) -> None:
        markers = version_markers(c.title)
        vt = next((MARKER_TO_VERSION[m] for m in markers if m in MARKER_TO_VERSION), "original")
        upd = dict(title=c.title, artists_json=canon_artists(s, t.user_id, [*c.artists, *left_out(list(t.artists_json or []), c.artists)] or t.artists_json), isrc=c.isrc or t.isrc,
                   explicit=c.explicit, version_type=vt, match_status="auto",
                   match_confidence=score, match_note=json.dumps(proposal, ensure_ascii=False))
        if c.source == "deezer":
            upd["deezer_id"] = int(c.source_id)
        if c.raw.get("acoustid"):
            upd["acoustid"] = c.raw["acoustid"]
        moves = bool(c.album) and not self._single_of_album(s, t, c)
        if moves:
            album = find_or_create_album(s, w, t.user_id, c.album, c.album_artists or c.artists[:1], c.year)
            if c.source == "deezer" and c.album_id and not album.deezer_id:
                w.update(album, deezer_id=int(c.album_id))
            old_album_id = t.album_id
            upd.update(album_id=album.id, track_no=c.track_no or t.track_no, disc_no=c.disc_no or t.disc_no)
            cover = s.get(Cover, album.cover_file_hash) if album.cover_file_hash else None
            if c.cover_url:
                if cover is None or cover.width < 1000:
                    data = self.api.get_bytes(c.cover_url)
                    if data:
                        nc = store_cover(s, w, self.app.cfg.covers_dir, data, c.source)
                        if nc is not None:
                            w.update(album, cover_file_hash=nc.hash)
                            cover = nc
            if cover is not None:
                upd["palette_json"] = cover.palette_json
        w.update(t, **upd)
        if moves and old_album_id and old_album_id != t.album_id:
            self._drop_if_empty(s, w, old_album_id)

    @staticmethod
    def _single_of_album(s, t: Track, c: Candidate) -> bool:
        """The song was found as its single, and here it stands in an album with others: it stays there (owner 2026-12-08:
        «Твои фотографии» left «nwb+», an album Deezer does not have)."""
        old = s.get(Album, t.album_id) if t.album_id else None
        if old is None or _title_key(c.album) != _title_key(c.title) or _title_key(old.title) == _title_key(c.title):
            return False
        return s.scalar(select(Track.id).where(Track.album_id == old.id, Track.id != t.id, Track.deleted.is_(False),
                                               Track.preview.is_(False)).limit(1)) is not None

    @staticmethod
    def _drop_if_empty(s, w, album_id: str) -> None:
        s.flush()
        left = s.scalar(select(Track.id).where(Track.album_id == album_id, Track.deleted.is_(False)).limit(1))
        old = s.get(Album, album_id)
        if left is None and old is not None and not old.deleted:
            w.delete(old)

    def uncovered(self, text: str, title: str, artists: list[str]) -> str:
        """The words behind asterisks from Genius (library/stars.py); as it was when Genius does not have them or does not answer."""
        from ..library import stars
        from .genius import for_app

        if not self.app.cfg.lyrics_extra_sources or not stars.starred(text):
            return text
        try:
            full = for_app(self.app, self.api).lyrics(title, artists)
        except Exception:  # unofficial: a failure is only «nothing from Genius»
            return text
        return stars.uncover(text, full["plainLyrics"]) if full else text

    def uncover(self, track_id: str) -> None:
        """The same for a text that is here already."""
        with self.app.db.session() as s:
            t, ly = s.get(Track, track_id), s.get(Lyrics, track_id)
            title, artists, text = t.title, list(t.artists_json or [""]), ly.lrc_text
        new = self.uncovered(text, title, artists)
        with self.app.db.session() as s:
            ly = s.get(Lyrics, track_id)
            if new != text and ly is not None and ly.lrc_text == text:
                self.app.writer_for(s, ly).update(ly, lrc_text=new)

    def enrich(self, track_id: str, fresh: bool = False, redo: bool = False) -> None:
        """MBID by ISRC + lyrics: LRCLIB → (no synced there) NetEase → LRCLIB's plain text → Genius (plain) → «none».
        The time of the last check is the HLC of lyrics.source (touched even when nothing new turned up).
        `redo` (the lyrics panel's «Найти ещё раз» / re-check): a synced text is looked up too, and an LRCLIB
        text that the lookup no longer finds is dropped — it was someone else's song (a network error raises)."""
        with self.app.db.session() as s:
            t = s.get(Track, track_id)
            album = s.get(Album, t.album_id) if t.album_id else None
            isrc, mbid = t.isrc, t.mb_recording_id
            title, dur = t.title, t.duration_ms
            artists = list(t.artists_json or [""])
            album_title = album.title if album else None
            lyr = s.get(Lyrics, track_id)
            need_lyrics = fresh or redo or lyr is None or lyr.kind not in ("synced", "word_synced")
        rec = self.mb.recording_by_isrc(isrc) if isrc and not mbid else None
        found = self.find_lyrics(title, artists, album_title, dur, cache=not fresh) if need_lyrics else None
        if need_lyrics and not (found or {}).get("syncedLyrics") and self.app.cfg.lyrics_extra_sources:
            try:
                extra = NetEase(self.api).find(title, ", ".join(artists), dur, cache=not fresh)
            except Exception:  # a flaky unofficial API must not break matching
                extra = None
            if extra:
                found = extra
        if need_lyrics and not (found or {}).get("syncedLyrics") and not (found or {}).get("plainLyrics") \
                and self.app.cfg.lyrics_extra_sources:
            # the last resort, plain text without timing (owner 2026-12-21: 29 of 30 tracks with no text have it there)
            try:
                from .genius import for_app

                extra = for_app(self.app, self.api).lyrics(title, artists, cache=not fresh)
            except Exception:  # unofficial: a failure is only «nothing from Genius»
                extra = None
            if extra:
                found = extra
        if found:
            for k in ("syncedLyrics", "plainLyrics"):
                if found.get(k) and found.get("source") != "genius":
                    found = {**found, k: self.uncovered(found[k], title, artists)}
        with self.app.db.session() as s:
            t = s.get(Track, track_id)
            w = self.app.writer_for(s, t)  # a «Поток» cache track keeps its rows local
            if rec:
                w.update(t, mb_recording_id=rec["id"])
            cur = s.get(Lyrics, track_id)
            synced = (found or {}).get("syncedLyrics")
            text, kind = (synced, "synced") if synced else ((found or {}).get("plainLyrics"), "plain")
            if need_lyrics and text and not (cur is not None and cur.kind == kind and cur.lrc_text == text):
                w.upsert(Lyrics, {"track_id": track_id}, kind=kind, source=(found or {}).get("source", "lrclib"),
                         lrc_text=text)
            elif cur is None:
                w.create(Lyrics, track_id=track_id, kind="none", source="lrclib", lrc_text="", offset_ms=0)
            elif need_lyrics and not text and redo and cur.source == "lrclib" and cur.kind != "none":
                w.update(cur, kind="none", lrc_text="")
                w.touch(cur, "source")
            elif need_lyrics:
                w.touch(cur, "source")  # checked again, nothing better: remember when

    def find_lyrics(self, title: str, artists: list[str], album: str | None, dur: int, cache: bool = True) -> dict | None:
        """LRCLIB under the track's own name first, then as an upload names it differently (2026-12-06, owner:
        SoundCloud tracks got no text): «шофёр +eelijahh (fumiko!) [на всех площадках]» → «шофёр», the account
        «Kai Angel & 9mice» → «Kai Angel», «KYLIE MINOGUE» → «KYLIE» (the store's shorter name — its text must
        be the same song: the same plain text when one is known, else the length ±2 s)."""
        from ..ingest.scoring import upload_title
        from ..library.tags import split_artists
        from .normalize import _PAREN

        def better(a: dict | None, b: dict | None) -> dict | None:
            return b if (b or {}).get("syncedLyrics") and not (a or {}).get("syncedLyrics") else (a or b)

        first = (artists or [""])[0]
        found = self.lrclib.find(title, first, album, dur, cache=cache)
        if (found or {}).get("syncedLyrics"):
            return found
        clean = re.sub(r"\s+", " ", _PAREN.sub(" ", upload_title(title))).strip(" -–—") or title
        names = list(dict.fromkeys([x for a in artists or [""] for x in split_artists(a) or [a]]))
        m = re.split(r"\s+[-–—]\s+", clean, maxsplit=1)  # «Artist - Title» left in a title
        tries = [(clean, a) for a in names] + ([(m[1], m[0])] if len(m) == 2 else [])
        for t, a in dict.fromkeys(tries):
            if (t, a) == (title, first) or not t or not a:
                continue
            found = better(found, self.lrclib.find(t, a, None, dur, cache=cache))
            if (found or {}).get("syncedLyrics"):
                return found
        words = clean.split()
        for n in range(len(words) - 1, 0, -1):  # the store's shorter title
            alt = self.lrclib.find(" ".join(words[:n]), names[0] if names else first, None, dur, cache=cache)
            if not (alt or {}).get("syncedLyrics") or abs((alt.get("duration") or 0) * 1000 - dur) > 2000:
                continue
            plain = (found or {}).get("plainLyrics")
            if plain and _text_sim(plain, alt.get("plainLyrics") or alt["syncedLyrics"]) < 0.6:
                continue
            return alt
        return found

    def run(self, statuses=("none",), workers: int = 6,
            progress: Callable[[int, int], None] | None = None) -> MatchReport:
        with self.app.db.session() as s:
            ids = list(s.scalars(select(Track.id).where(Track.user_id == self.app.user_id,
                                                        Track.deleted.is_(False),
                                                        Track.match_status.in_(statuses))))
        report = MatchReport()
        done = 0

        def one(tid: str) -> None:
            try:
                self.match_track(tid, report)
            except Exception as e:
                report.errors.append((tid, repr(e)))

        with ThreadPoolExecutor(workers) as pool:
            for _ in pool.map(one, ids):
                done += 1
                if progress:
                    progress(done, len(ids))
        return report


def _text_sim(a: str, b: str) -> float:
    from rapidfuzz import fuzz

    def clean(t: str) -> str:
        return re.sub(r"\s+", " ", re.sub(r"\[[\d:.]+\]", " ", t)).strip().lower()
    return fuzz.token_set_ratio(clean(a), clean(b)) / 100


def other_releases_back(app: App) -> int:
    """Tracks the import matched by name alone to another release of another length (before 2026-12-12,
    `other_release`): the file's own tags come back and the store's proposal waits in «Проверить». Matches the
    audio confirmed, or that keep the file's album, stay. No network."""
    from ..library.tags import read_tags

    back = 0
    with ALBUM_LOCK, app.db.session() as s:
        w = app.writer(s)
        rows = s.execute(select(Track, File).join(File, File.sha256_audio == Track.file_hash).where(
            Track.user_id == app.user_id, Track.deleted.is_(False), Track.preview.is_(False),
            Track.match_status == "auto", Track.match_note.like("%длительность отличается%"))).all()
        for t, f in rows:
            p = json.loads(t.match_note or "null") or {}
            path = app.cfg.lib_root / f.path_rel
            if not p.get("title") or f.deleted or not path.exists():
                continue
            if any(r.startswith(("AcoustID", "отпечаток совпал")) for r in p.get("reasons", [])):
                continue
            tags = read_tags(path)
            own_album = tags.album or tags.title
            c = Candidate(source=p.get("source", ""), source_id=str(p.get("id", "")), title=p["title"],
                          artists=p.get("artists") or [], duration_ms=p.get("duration_ms") or 0, album=p.get("album"),
                          isrc=p.get("isrc"))
            if not tags.title or not other_release(f.duration_ms, own_album, c, False, tags.isrc):
                continue
            album = find_or_create_album(s, w, t.user_id, own_album, tags.album_artists or tags.artists[:1], tags.year)
            p["reasons"] = [*p.get("reasons", []), f"другой релиз: «{c.album}», у файла «{own_album}»"]
            upd = dict(title=tags.title, artists_json=canon_artists(s, t.user_id, tags.artists or t.artists_json),
                       album_id=album.id, track_no=tags.track_no, disc_no=tags.disc_no, isrc=tags.isrc,
                       deezer_id=None, explicit=None, genre=tags.genre, version_type="original", palette_json=None,
                       match_status="review", match_confidence=min(t.match_confidence or 0, app.cfg.match_threshold - 0.01),
                       match_note=json.dumps(p, ensure_ascii=False))
            if tags.picture and (cover := store_cover(s, w, app.cfg.covers_dir, tags.picture, "embedded")) is not None:
                upd["palette_json"] = cover.palette_json
                if album.cover_file_hash is None:
                    w.update(album, cover_file_hash=cover.hash)
            elif album.cover_file_hash and (cover := s.get(Cover, album.cover_file_hash)) is not None:
                upd["palette_json"] = cover.palette_json
            old = t.album_id
            w.update(t, **upd)
            if old and old != album.id:
                Matcher._drop_if_empty(s, w, old)
            back += 1
    return back
