"""Ingest pipeline (SPEC §6.1):
  query -> canon -> audio candidates -> originality score -> download best -> verify by audio -> library
Low confidence goes to «Проверить» (file kept in staging), very low is "not found". Never lossy->lossy."""

from __future__ import annotations

import json
import logging
import os
import re
import shutil
import threading
import traceback
from collections import Counter
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from pathlib import Path

from sqlalchemy import select

from .. import complaints
from ..context import App
from ..db.ids import uuid7
from ..db.models import Album, Cover, File, IngestItem, Track
from ..db.ops import is_published, now_ms
from ..library import refetch
from ..library.covers import small_jpeg, store_cover
from ..library.dedup import _title_key, canon_artists, name_key, same_song
from ..library.genres import deezer_genre
from ..library.paths import library_path
from ..library.probe import audio_hash, ensure_playable, probe, to_flac
from ..library.scanner import ALBUM_LOCK, find_or_create_album
from ..library.tags import clean_title, read_tags
from ..metadata.fingerprint import MATCH_SIM, FingerprintService, correlate
from ..metadata.http import ApiClient
from ..metadata.matcher import MARKER_TO_VERSION, Matcher
from ..metadata.normalize import artist_coverage, norm_title, title_sim, version_markers
from ..metadata.sources import Deezer, ITunes, LrcLib
from . import offers
from .audiocheck import censor_gaps, censored_vs, is_fake_lossless
from .canon import Canon, CanonResolver, parse_query
from .scoring import AUTO, REVIEW, AudioEvidence, Score, score
from .sources.bandcamp import Bandcamp
from .sources.base import AudioCandidate, Source, is_net_error
from .sources.friends import Friends, good_enough
from .sources.hitparad import HitParad
from .sources.inbox import Inbox
from .sources.soulseek import Slskd
from .sources.soundcloud import SoundCloud
from .sources.youtube import YouTubeBlocked, YouTubeMusic
from .sources.youtube import anyway as yt_anyway
from .sources.youtube import blocked as yt_blocked
from .wordcheck import MIN_CORR, RESUNG_CORR, Compared, compare, edit_groups, other_mix, verdicts

MAX_DOWNLOADS = 3
CROSS_MAX = 9  # downloads for the censorship comparison («ищет, пока не найдёт»)

# swearing in the lyrics (Russian roots + English): the song is explicit, whatever the store says
_SWEAR = re.compile(r"(?<![а-яёєії])(?:на|по|за|у|от|до|вы|раз|при|про|ни|а)?(?:ху[йеёияюєї]|пизд|[её]б[аеиоуыл]|бля"
                    r"|сук[аиуе]?(?![а-яёєії])|сучк|сучар|муда|пид[оа]р|залуп|шлюх|гандон|жоп[аеуыо]|пусси|пуси(?![а-яё])"
                    r"|фак(?:аю|аешь|ает|ал[аи]?|ать|ну|нул[аи]?|инг)?(?![а-яё])|бич(?:ей|и|ам)?(?![а-яё])"
                    r"|сос(?:ёт|ет|ешь|ала?|ать|и)(?![а-яё]))"
                    r"|\b(?:fuck|shit|bitch|nigga|motherfuck|pussy|punani)|\b(?:dick|hoes?)\b", re.I)

# the censorship rules (word lists above, wordcheck): bump when they change — files checked under older rules are
# checked again (owner 2026-12-05: «Arguments & Facts» stayed censored — checked before «drugs/курим/зенов» counted)
CHECK_V = 3  # 3 (2026-12-06): +факаю/пуси/сучки, re-sung edits (edit_marks), a muted version does not vote

log = logging.getLogger("hearth.ingest")
_REF_LOCK = threading.Lock()


def _rank(x: tuple) -> tuple[float, float]:
    """Downloaded versions of equal score: the one more like the store's recording (owner 2026-12-10: a «madk1d»
    account's upload, fingerprint 0.80, won over a re-upload with 0.95 for being «official»)."""
    ev = x[3]
    return round(x[1].value, 3), (ev.fingerprint_sim or 0) if ev is not None else 0


def swears(text: str) -> bool:
    return bool(text and _SWEAR.search(text))


# words Russian releases get muted for besides swearing (2026-12-05: YouTube Music and the Deezer preview of
# Pharaoh «Козловский» mute «шишки», «Дико, например» — «сативы»)
_DRUGS = re.compile(r"(?<![а-яёєії])(?:опиу?м|опиат|морфи[нй]|шишк|сатив|индик[аи]|косяк|косячо|ганж|гаш[иі]ш|марихуан|кокаин|кокс[аеуы]?(?![а-яё])"
                    r"|мефедрон|меф(?:а|ом|у)?(?![а-яё])|амфетамин|героин|метадон|спайс|закладк|барыг|занюх|нюхн|ксанакс"
                    r"|перкосет|перк(?:и|ов|ам|ами|у|ом)?(?![а-яё])|таблет|кодеин|экстази|мдма|джоинт|бонг(?![а-яё])|блант|план(?:чик)?ом|дудк[аеу]"
                    r"|трав(?:ку|кой|ка)(?![а-яё])|наркот|нарко(?![а-яё])|кур(?:им|ю|ит|ишь|ят|нуть|нул[аи]?)(?![а-яё])"
                    r"|накур|скур|зен(?:ов|ы|ами|ах)(?![а-яё])|ду(?:ет|ем|ют|ешь)(?![а-яё])|молли)"
                    r"|\b(?:weed|kush|xanax|xanny|xans?|percocet|codeine|cocaine|coke|molly|mdma|lsd|blunt|drugs?|lean)\b", re.I)
_LRC_LINE = re.compile(r"^\[(\d+):(\d+(?:\.\d+)?)\](.*)$")


def sensitive_lines(synced: str, plain: str = "") -> tuple[bool, list[float]]:
    """(the song has words that labels mute, start times of those lines in seconds — when the lyrics are synced)."""
    hit, wins = sensitive_windows(synced, plain)
    return hit, [a for a, _ in wins]


def sensitive_windows(synced: str, plain: str = "") -> tuple[bool, list[tuple[float, float]]]:
    """(the song has words that labels mute, [(start, end)] seconds of the lines with them — the end is where the
    next line starts, ≤ 8 s later). Only there can a version differ by censorship (wordcheck.verdicts)."""
    lines = []
    for line in (synced or "").splitlines():
        m = _LRC_LINE.match(line.strip())
        if m:
            lines.append((round(int(m[1]) * 60 + float(m[2]), 2), m[3]))
    wins: list[tuple[float, float]] = []
    for k, (t, text) in enumerate(lines):
        if _SWEAR.search(text) or _DRUGS.search(text):
            nxt = lines[k + 1][0] if k + 1 < len(lines) else t + 8
            wins.append((t, round(min(max(nxt, t + 1), t + 8), 2)))
    hit = bool(wins)
    if not hit and plain:
        hit = bool(_SWEAR.search(plain) or _DRUGS.search(plain))
    return hit, wins


# the label's own text shows it is an edit (2026-12-06, ПАРАНОЙЯ «Шофёр»: «Мы не пропагандируем употребление
# -тиков…», «Кладу п- на язык») — the store audio is re-sung, not muted: no loudness drop to find
_DISCLAIMER = re.compile(r"не пропагандир|уголовн\w* ответственност|запрещен\w* на территории|18\s*\+\s*(?:контент|содерж)",
                         re.I)
_CUT_WORD = re.compile(r"(?<![\w-])[а-яёa-z]{1,3}-(?=\s|$)|(?<=\s)-[а-яёa-z]{2,}", re.I | re.M)


def edit_marks(synced: str, plain: str = "") -> list[str]:
    """Signs in the lyrics that this text (and so the store audio) is a censored edit: a disclaimer, words cut
    to a «п-» / «-тиков»."""
    # both: one LRCLIB entry of «Шофёр» has the original words as plain text and the edit as synced lines
    text = re.sub(r"\[[\d:.]+\]", " ", f"{synced or ''}\n{plain or ''}")
    out = []
    if _DISCLAIMER.search(text):
        out.append("дисклеймер в тексте")
    cut = _CUT_WORD.findall(text)
    if len(cut) >= 2:
        out.append(f"обрезанные слова: {', '.join(c.strip() for c in cut[:4])}")
    return out


# What a running item is doing, for the player bar (owner 2026-12-06: «загружается…» for half a minute said nothing).
# In memory only: item id -> (kind, text, since ms). kind «compare» = the censorship comparison, which the user may
# cut short («Играть сейчас»: HURRY) — the best version so far plays and the check runs again in the background.
STAGE: dict[str, tuple[str, str, int]] = {}
HURRY: set[str] = set()
HURRY_AFTER_MS = 15_000  # «Играть сейчас» shows up when the comparison takes longer than this


LATER = "попробуй позже"  # in a reason: a source did not answer — not «нет такого трека»; tried again sooner
YT_BLOCKED = f"YouTube временно не отдаёт музыку этому адресу — {LATER}"
MIRROR_DOWN = f"сайт, где бывает версия без цензуры, сейчас отвечает ошибкой — {LATER}"


NET_DOWN = f"источники не отвечают, обрывается соединение — {LATER}"
ONLY_SURE = "поток: только уверенные совпадения"
FALLBACK_TEXT = {"censored": "с цензурой", "quality": "в худшем качестве", "unsure": "похожа, но не точно она",
                 "other": "с другого релиза"}
ASK_KINDS = {"unsure", "other"}  # never taken without asking, whatever «Настройки» say
OFFER_MS = 86_400_000  # an offered version waits a day in staging, then it is searched again


DRM = "на SoundCloud трек есть, но защищён от скачивания (DRM)"


def drm_url(tried: list[dict]) -> str | None:
    """The asked song on SoundCloud under DRM: it can be heard there, not saved (owner 2026-12-23: 0x3 «Khaki», «Kriss» are
    on the distributor's account; the player only said «YouTube не отвечает»)."""
    hits = [t["candidate"] for t in tried if "DRM" in (t.get("error") or "") and (t.get("candidate") or {}).get("source") == "soundcloud"]
    hits.sort(key=lambda c: not c.get("official"))
    return next((u for c in hits if (u := (c.get("extra") or {}).get("url") or c.get("url") or "").startswith("https://")), None)


def _down(tried: list[dict]) -> list[str]:
    """Sources that failed us during this search (2026-12-06, ERRDAY: YouTube's version is muted, the mirror's is not,
    and the mirror answered HTTP 500 for an hour)."""
    mirror = any(t.get("error") and (t.get("candidate") or {}).get("source") == "hitparad" for t in tried)
    net = bool(tried) and all(is_net_error(t.get("error") or "") for t in tried)
    return [YT_BLOCKED] * yt_blocked() + ([NET_DOWN] if net else [MIRROR_DOWN] * mirror)


@dataclass
class Outcome:
    canon: Canon | None
    best: AudioCandidate | None
    score: Score | None
    staged: Path | None
    evidence: AudioEvidence | None
    tried: list[dict]


REGIONAL = 12  # a release sold in so few countries, Russia among them, may be the local edition


def _preview_key(canon: Canon) -> str:
    return canon.extra.get("reference") or (f"deezer:{canon.deezer_id}" if canon.deezer_id else canon.preview)


WEB_NAMES = {"youtube": "YouTube", "soundcloud": "SoundCloud", "hitparad": "hitparad", "bandcamp": "Bandcamp"}
FALLBACKS = (HitParad, Bandcamp)  # asked when the others have nothing
_REFUSED = re.compile(r"YouTubeBlocked|not a bot|HTTP (?:Error )?(?:403|429|5\d\d)|(?:Client|Server) error '(?:403|429|5\d\d)")


def _silent(answers: dict[str, dict]) -> list[str]:
    """Sources that were asked and did not do their part: the search failed, or every download was refused."""
    return [k for k, a in answers.items()
            if a.get("error") or a.get("failed") and not a.get("got") and (
                is_net_error(a["download_error"]) or _REFUSED.search(a["download_error"]))]


def _yt_note(canon: Canon) -> str | None:
    """A YouTube video picked by hand: which one and whose channel, on the track itself — the ingest items stay on the
    device that fetched it, the track is synced (owner 2026-12-18: on the laptop cherilady was no YouTube author)."""
    if (canon.extra.get("direct") or {}).get("source") != "youtube":
        return None
    return json.dumps({"source": "youtube", "yt_id": canon.extra.get("yt_id"), "yt_channel": canon.extra.get("yt_channel")})


def _yt_cover(api, canon: Canon) -> bytes | None:
    """A video's picture as a square cover: the biggest thumbnail there is, its centre (the 16:9 frame, not the
    letterboxed 4:3 hqdefault)."""
    from ..api.library import _square_jpeg

    vid = canon.extra.get("yt_id")
    for name in ("maxresdefault", "hq720", "mqdefault"):
        try:
            data = api.get_bytes(f"https://i.ytimg.com/vi/{vid}/{name}.jpg")
            if data:
                return _square_jpeg(data)
        except Exception:
            continue
    return None


class Ingest:
    def __init__(self, app: App, sources: list[Source] | None = None, on_update: Callable[[IngestItem], None] = lambda _: None):
        self.app = app
        self.give_way: Callable[[Ingest, str], None] | None = None  # set by the worker
        self.api = ApiClient(app.db, app.cfg.user_agent)
        self.resolver = CanonResolver(self.api)
        self.deezer = Deezer(self.api)
        self.fps = FingerprintService(app, self.api)
        cfg = app.cfg
        self.sources = sources if sources is not None else [
            Inbox(cfg.inbox_dir),
            Friends(app),
            Slskd(cfg.slskd_url, cfg.slskd_api_key, cfg.slskd_downloads_dir),
            YouTubeMusic(cfg.youtube_enabled),
            SoundCloud(cfg.soundcloud_enabled),
            HitParad(cfg.mirrors_enabled),  # these two only as a fallback: see candidates()
            Bandcamp(cfg.bandcamp_enabled),
        ]
        self.on_update = on_update
        # of the search going on: candidates, versions downloaded and checked, connection failures per source
        self._cands: list[tuple[AudioCandidate, Score]] = []
        self._have: dict[str, tuple[AudioCandidate, Score, Path, AudioEvidence]] = {}
        self._net_fails: Counter[str] = Counter()
        self._asked: dict[str, dict] = {}  # web source -> {found} | {error}: what its search answered

    # ---- canon ---------------------------------------------------------------------------------
    def resolve(self, query: str) -> Canon | None:
        q = query.strip()
        if "open.spotify.com" in q:
            return self.resolver.from_spotify_url(q)
        if re.fullmatch(r"[A-Z]{2}[A-Z0-9]{3}\d{7}", q.replace("-", "").upper()):
            return self.resolver.from_isrc(q.replace("-", "").upper())
        canon = self.resolver.from_text(q)
        if canon is None:  # not on Deezer (SoundCloud-only releases): search the sources by the query itself
            artists, title = parse_query(q)
            if artists and title:
                canon = Canon(title=title, artists=artists, source="text")
        return canon

    def complete(self, canon: Canon) -> Canon:
        """CSV canons carry Spotify's credits/ISRC; add a Deezer id + preview for audio verification.
        Then make sure the canon is the original (2026-12-05): a canon straight from a Deezer list («Поток»,
        «Новые находки») skipped the explicit-first rule, and Russian releases are often marked «not explicit»
        on Deezer while the song swears — the lyrics tell."""
        canon = self._complete(canon)
        if canon.explicit is not True and canon.deezer_id and not canon.extra.get("explicit_checked"):
            canon.extra["explicit_checked"] = True
            try:
                c = self.deezer.track(canon.deezer_id)
                alt = self.resolver._prefer_explicit(c) if c else None
            except Exception:
                alt = None
            if alt is not None and alt.explicit and alt.source_id != canon.deezer_id:
                canon.title, canon.artists, canon.duration_ms = alt.title, alt.artists or canon.artists, alt.duration_ms
                canon.isrc, canon.deezer_id, canon.preview = alt.isrc, alt.source_id, alt.preview
                canon.explicit, canon.album = True, alt.album or canon.album
                canon.extra["explicit_from"] = "deezer"
        self._original_release(canon)
        if "sensitive" not in canon.extra:
            d = self._lyrics(canon)
            synced, plain = d.get("syncedLyrics") or "", d.get("plainLyrics") or ""
            if not (synced or plain):
                # LRCLIB does not know the song: Genius's text decides whether it swears (owner 2026-12-22: THRILL
                # PILL «Не еби мозги» — no lyrics, so the muted chorus was never compared with other versions)
                plain = self._genius_text(canon)
            if canon.explicit is not True and swears(plain or synced):
                canon.explicit = True  # the song swears: an edit without it is not the original
                canon.extra["explicit_from"] = "lyrics"
            # words that get muted (swearing, drugs): versions from several sources are compared (find)
            canon.extra["sensitive"], wins = sensitive_windows(synced, plain)
            marks = d.get("replaced_edit") or edit_marks(synced, plain)
            if marks:  # the store's version is the edit: every version that sings other words is compared
                canon.extra["sensitive"] = True
                canon.extra["edited"] = marks
            if canon.extra.get("store_title"):
                canon.extra["sensitive"] = True  # the edition exists: versions are compared whatever the text says
            if swears(canon.title):
                canon.extra["sensitive"] = True  # a title that swears: the song does, whatever text was found
            canon.extra["sensitive_at"] = [a for a, _ in wins]
            canon.extra["sensitive_win"] = [list(w) for w in wins]
        return canon

    def _original_release(self, canon: Canon) -> None:
        """Russia gets its own edition of a release: the same barcode, words cut from the sound and from the titles
        (2026-12-20, Платина: «На грязном (Диана)» is «На красном (Диана)» on Deezer for RU + BY, «Сердце для шалав» is
        «Сердце для ш»; from a Russian address Deezer shows only that one). The American store's entry at the same
        place of the same barcode is the original: its title is searched for, its preview is the reference."""
        if not canon.deezer_id or canon.extra.get("edition_checked"):
            return
        try:
            c = self.deezer.track(canon.deezer_id)
            where = set((c.raw if c else {}).get("available_countries") or [])
            if c is None or "RU" not in where or len(where) > REGIONAL or not c.album_id or not c.track_no:
                return
            upc = (self.api.get_json(f"{self.deezer.BASE}/album/{c.album_id}") or {}).get("upc")
            rows = ITunes(self.api).by_upc(upc) if upc else []
        except Exception as e:
            log.info("original release %s: %r", canon.query_text, e)
            return  # no answer: asked again at the next search
        canon.extra["edition_checked"] = True
        d = next((d for d in rows if d.get("trackNumber") == c.track_no and (d.get("discNumber") or 1) == (c.disc_no or 1)
                  and abs((d.get("trackTimeMillis") or 0) - c.duration_ms) <= 2000), None)
        if d is None or not d.get("trackName") or d.get("trackExplicitness") == "cleaned":
            return
        if d.get("previewUrl"):
            canon.preview = canon.extra["reference"] = d["previewUrl"]
        title = clean_title(d["trackName"])[0]
        if norm_title(title) != norm_title(canon.title):
            log.info("original title: %s -> %s", canon.query_text, title)
            canon.extra["store_title"], canon.title = canon.title, title
            canon.isrc = None  # the edition's own: it would vouch for the censored file
            canon.explicit = True
            canon.extra.pop("sensitive", None)  # the words of the original title's text

    def _lyrics(self, canon: Canon) -> dict:
        try:
            return LrcLib(self.api).find(canon.title, canon.artists[0] if canon.artists else "", canon.album,
                                         canon.duration_ms or 0) or {}
        except Exception:
            return {}

    def _genius_text(self, canon: Canon) -> str:
        """Genius's plain text, only to tell whether the song has words that get muted (no timing: the whole song is
        compared). "" when Genius does not know it or does not answer."""
        try:
            from ..metadata.genius import for_app  # cut off: it raises at once (its own pause)

            d = for_app(self.app, self.api).lyrics(canon.title, list(canon.artists))
            return (d or {}).get("plainLyrics") or ""
        except Exception:
            return ""

    def _genius_cover(self, canon: Canon) -> bytes | None:
        """No store gave a cover: the one on Genius, if it is surely this release (owner 2026-12-22)."""
        try:
            from ..metadata.genius import for_app

            url = for_app(self.app, self.api).cover(canon.title, list(canon.artists), canon.album)
            data = self.api.get_bytes(url, timeout=10) if url else None
            return small_jpeg(data) if data else None
        except Exception:  # cut off: the daily run asks again
            return None

    def lyrics(self, canon: Canon) -> tuple[str, str]:
        """(synced LRC, plain) from LRCLIB; ("", "") when unknown."""
        d = self._lyrics(canon)
        return d.get("syncedLyrics") or "", d.get("plainLyrics") or ""

    def lyrics_text(self, canon: Canon) -> str:
        synced, plain = self.lyrics(canon)
        return plain or synced

    def _complete(self, canon: Canon) -> Canon:
        if canon.preview and canon.deezer_id:
            if not canon.cover_url:  # «Поток» canons come without a cover (29 of 40 cached tracks had none)
                try:
                    c = self.deezer.track(canon.deezer_id)
                except Exception:
                    c = None
                if c is not None:
                    canon.cover_url, canon.album = c.cover_url, canon.album or c.album
                    canon.year = canon.year or c.year
            return canon
        c = self.deezer.by_isrc(canon.isrc) if canon.isrc else None
        if c is None:
            alt = self.resolver.from_text(canon.query_text)
            if alt and abs(alt.duration_ms - canon.duration_ms) <= 3000:
                c = self.deezer.track(alt.deezer_id) if alt.deezer_id else None
        if c is not None:
            canon.deezer_id = canon.deezer_id or c.source_id
            canon.preview = canon.preview or c.preview
            canon.cover_url = canon.cover_url or c.cover_url
            canon.album = canon.album or c.album
            canon.year = canon.year or c.year
            canon.isrc = canon.isrc or c.isrc
            if canon.explicit is None:
                canon.explicit = c.explicit
            if not canon.duration_ms:
                canon.duration_ms = c.duration_ms
        return canon

    # ---- search & verify -------------------------------------------------------------------------
    def candidates(self, canon: Canon, query: str = "") -> list[tuple[AudioCandidate, Score]]:
        """Every source at once (2026-12-05: one after another took ~20 s of a sensitive song's ~45 s — the time
        is network waits, not CPU). An old MP3 mirror only when the song has words that get muted, or when the
        others found nothing usable."""
        def from_source(src: Source) -> list[tuple[AudioCandidate, Score]]:
            try:
                if not src.available():
                    if src.name == "youtube" and yt_blocked():
                        self._asked[src.name] = {"error": "YouTubeBlocked: paused"}
                    return []
                found = src.search(canon)
                self._asked[src.name] = {"found": len(found)}
            except Exception as e:
                self._asked[src.name] = {"error": repr(e)[:300]}
                if is_net_error(e):
                    self._net_fails[src.name] += 1
                    log.info("search %s: %r", src.name, e)
                    return []
                traceback.print_exc()
                return []
            if isinstance(src, (YouTubeMusic, SoundCloud)):
                pre = sorted(found, key=lambda c: score(canon, c, query=query).value, reverse=True)[:4]

                def full(c):
                    try:
                        return src.details(c)
                    except YouTubeBlocked:
                        # refused, though its search is open: the first of the label's uploads with this very name is surely it
                        if c.official and c in found[:3] and _title_key(c.title) == _title_key(canon.title):
                            self._asked[src.name]["there"] = c.url
                        return c
                    except Exception:
                        return c
                with ThreadPoolExecutor(4) as pool:
                    found = list(pool.map(full, pre)) + [c for c in found if c not in pre]
            return [(c, score(canon, c, query=query)) for c in found]

        sensitive = bool(canon.extra.get("sensitive"))
        first = [x for x in self.sources if not isinstance(x, FALLBACKS) or sensitive and isinstance(x, HitParad)]
        with ThreadPoolExecutor(max(1, len(first))) as pool:
            out = [r for rs in pool.map(from_source, first) for r in rs]
        if not any(x[1].value >= REVIEW for x in out):
            for src in self.sources:
                if isinstance(src, FALLBACKS) and src not in first:
                    out += from_source(src)
        out.sort(key=lambda x: x[1].value, reverse=True)
        return out

    def _source(self, name: str) -> Source:
        return next(s for s in self.sources if s.name == name)

    def evidence(self, canon: Canon, path: Path) -> AudioEvidence:
        ev = AudioEvidence()
        info = probe(path)
        ev.duration_ms = info.duration_ms
        ev.isrc = read_tags(path).isrc
        if info.lossless:
            ev.fake_lossless = is_fake_lossless(path)
        # the fingerprint (fpcalc) and the censorship checks (ffmpeg) are separate processes: at the same time
        fp_job = None
        pool = ThreadPoolExecutor(1) if canon.preview and not canon.extra.get("no_reference") and self.fps.fp.available else None
        if pool is not None:
            fp_job = pool.submit(self.fps.fp.compute, path)
        if canon.explicit:
            ev.censor_gaps = censor_gaps(path)
            ref = self._reference(canon, path.parent.parent)
            if ref is not None:
                try:
                    ev.censor_holes, _ = censored_vs(ref, path)
                except Exception:
                    traceback.print_exc()
        if pool is not None and fp_job is not None:
            local = fp_job.result()
            pool.shutdown()
            pv = self.fps.preview(_preview_key(canon), canon.preview)
            # some previews are cut to ~8 s (Kai Angel «KYLIE», 2026-12-06): < 80 frames gave 0.00 = «mismatch» and
            # sank every version. ≥ 5 s: the whole clip must overlap; shorter = unknown
            if local and pv and len(pv.raw) >= 40:
                ev.fingerprint_sim = correlate(local.raw, pv.raw, min_overlap=min(80, len(pv.raw)))[0]
        ev.speed = self._speed(canon, path, ev.duration_ms)
        return ev

    def _speed(self, canon: Canon, path: Path, file_ms: int | None) -> dict | None:
        """speedcheck: the file is the original sped up / slowed? Only when the length is off (owner 2026-12-10)."""
        from . import speedcheck

        staged = self.app.cfg.staging_dir.resolve()
        if not path.resolve().is_relative_to(staged):
            return None  # the library's own file (verify_file): no reference.mp3 next to it
        if (not canon.preview or canon.extra.get("no_reference") or not canon.duration_ms or not file_ms
                or abs(file_ms - canon.duration_ms) < speedcheck.MIN_DIFF_MS
                or abs(file_ms / canon.duration_ms - 1) > speedcheck.MAX_RATIO):
            return None
        try:
            with _REF_LOCK:  # the same file as the censorship reference: one download per item
                ref = self._reference_locked(canon, path.parent.parent)
            sp = speedcheck.check(ref, path, file_ms, canon.duration_ms) if ref is not None else None
        except Exception as e:
            log.info("speed %s: %r", canon.query_text, e)
            return None
        if sp is not None:
            log.info("speed %s: %s ×%.4f (%.2f → %.2f)", canon.query_text, sp.kind, sp.rate, sp.before, sp.after)
        return sp.to_json() if sp else None

    def _reference(self, canon: Canon, workdir: Path) -> Path | None:
        """The Deezer preview of an explicit canon, saved once per item: the uncensored reference. Not when the
        canon is explicit only by its lyrics — then Deezer's own audio may be the edit."""
        if not canon.deezer_id or canon.extra.get("explicit_from") == "lyrics" and not canon.extra.get("reference"):
            return None
        with _REF_LOCK:  # versions are checked in parallel (_cross_check): one download, no half-written file
            return self._reference_locked(canon, workdir)

    def _reference_locked(self, canon: Canon, workdir: Path) -> Path | None:
        p = workdir / "reference.mp3"
        if p.exists():
            return p if p.stat().st_size > 0 else None
        url = canon.extra.get("reference")  # of the original release (_original_release), not the edition's own
        try:  # preview URLs are signed and expire: ask for a fresh one
            c = self.deezer.track(canon.deezer_id, fresh=True) if not url else None
            url = c.preview if c else url
        except Exception:
            url = None
        data = self.api.get_bytes(url or canon.preview) if (url or canon.preview) else None
        workdir.mkdir(parents=True, exist_ok=True)
        p.write_bytes(data or b"")
        return p if data else None

    def _checkpoint(self) -> None:
        """Between two steps of a search: the worker may hold it here while a newer request runs."""
        item = getattr(self, "_item", None)
        if item and self.give_way:
            self.give_way(self, item)

    def _stage(self, kind: str, text: str) -> None:
        self._checkpoint()
        item = getattr(self, "_item", None)
        if item:
            old = STAGE.get(item)
            STAGE[item] = (kind, text, old[2] if old and old[0] == kind else now_ms())

    def _hurried(self) -> bool:
        item = getattr(self, "_item", None)
        if item and item in HURRY:
            self._was_hurried = True
            return True
        return False

    def find(self, canon: Canon, workdir: Path, query: str = "", download: bool = True) -> Outcome:
        self._cands, self._have, self._net_fails, self._asked = [], {}, Counter(), {}
        if canon.extra.get("direct"):
            return self._direct(canon, workdir)
        if download and (d := canon.extra.get("pick") or canon.extra.get("prefer")):
            out = self._chosen(canon, d, workdir)
            if out.staged is not None or canon.extra.get("pick"):
                return out
        if download and self._friend_ok(canon):
            friend = self._from_friend(canon, workdir, query)
            if friend is not None:
                return friend
        if download and self._quick_ok(canon):
            self._stage("search", "беру с YouTube Music")
            quick = self._quick(canon, workdir, query)
            if quick is not None:
                return quick
        self._stage("search", "ищу во всех источниках")
        cands = self.candidates(canon, query)
        if download:
            self._stage("download", "скачиваю")
        from .scoring import restored_words

        if not canon.extra.get("sensitive") and any(restored_words(canon.title, c.title) for c, _ in cands):
            canon.extra["sensitive"] = True  # the store renamed it: its audio may be the edit too — compare
        # «Не тот — искать дальше»: candidates the user already rejected for this item
        excluded = set(canon.extra.get("exclude") or [])
        lo, hi = canon.extra.get("min_ms") or 0, canon.extra.get("max_ms") or float("inf")  # «трек обрезан» (complaints)
        cands = [(c, s) for c, s in cands if cand_key(c) not in excluded and (not c.duration_ms or lo <= c.duration_ms <= hi)]
        self._cands = cands
        tried: list[dict] = []
        best: tuple[AudioCandidate, Score, Path | None, AudioEvidence | None] | None = None
        got: list[tuple[AudioCandidate, Score, Path, AudioEvidence]] = []
        if canon.extra.get("verify_file") and download:
            self._seed_library(canon, tried, got)
            if got:
                best = got[0]
        if not download:
            if cands:
                c, s = cands[0]
                return Outcome(canon, c, s, None, None, [{"candidate": c.to_json(), "score": s.value, "reasons": s.reasons}])
            return Outcome(canon, None, None, None, None, [])
        # a song with words that get muted is compared anyway: its first downloads go in parallel (_cross_check),
        # not one by one first (owner 2026-12-05: album tracks of madk1d took minutes on Windows)
        parallel = (bool(canon.extra.get("sensitive")) and not canon.extra.get("defer_check")
                    and any(pre.value >= REVIEW for _, pre in cands))
        todo = [] if parallel else [x for x in cands if x[1].value >= REVIEW - 0.15]
        asked_mirror = {"hitparad", "bandcamp"} <= set(self._asked)
        while True:
            if not todo and not asked_mirror and not parallel and not self._have and tried:
                # found, but nothing could be downloaded: the mirror was not asked, it may have it
                asked_mirror = True
                more = [x for x in self._fallbacks(canon, query) if cand_key(x[0]) not in excluded]
                cands += more
                todo = [x for x in more if x[1].value >= REVIEW - 0.15]
            # a failed download is not a checked version: the next one is tried (up to 8 in all)
            if not todo or len(self._have) >= MAX_DOWNLOADS or len(tried) >= 8:
                break
            c, _ = todo.pop(0)
            if self._net_fails[c.source] >= 2:  # it does not answer now: the other sources
                continue
            self._checkpoint()
            try:
                path = ensure_playable(self._source(c.source).download(c, workdir / f"{len(tried)}"))
                ev = self.evidence(canon, path)
                s = score(canon, c, ev, query=query)
            except Exception as e:
                tried.append({"candidate": c.to_json(), "error": repr(e)})
                self._net_fails[c.source] += is_net_error(e)
                continue
            self._have[cand_key(c)] = (c, s, path, ev)
            tried.append({"candidate": c.to_json(), "score": s.value, "reasons": s.reasons,
                          "fingerprint": ev.fingerprint_sim, **({"speed": ev.speed} if ev.speed else {})})
            if s.value >= REVIEW:
                got.append((c, s, path, ev))
            if best is None or _rank((c, s, path, ev)) > _rank(best):
                best = (c, s, path, ev)
            if s.value >= AUTO and not ev.speed:  # a sped-up one: an untouched copy may come next
                break
        # owner 2026-12-05: censorship is the app's first priority — every path compares versions before the
        # track plays, «Слушать целиком» too (it used to skip it and play the store's edit: madk1d «Барыга»).
        # «defer_check» = compared later by an origin «verify» item (nothing sets it now; kept for old items)
        if (best is not None or parallel) and canon.extra.get("sensitive") and not canon.extra.get("defer_check"):
            best = self._cross_check(canon, cands, workdir, query, tried, got) or best
        if best is None:
            # nothing good enough to download: still explain why with the best rejected candidate
            if cands:
                return Outcome(canon, cands[0][0], cands[0][1], None, None, tried)
            return Outcome(canon, None, None, None, None, tried)
        return Outcome(canon, best[0], best[1], best[2], best[3], tried)

    def _fallbacks(self, canon: Canon, query: str) -> list[tuple[AudioCandidate, Score]]:
        """Found, but nothing could be downloaded: those that have not been asked yet."""
        out = []
        for x in self.sources:
            if not isinstance(x, FALLBACKS) or not x.available() or x.name in self._asked:
                continue
            try:
                found = [(c, score(canon, c, query=query)) for c in x.search(canon)]
                self._asked[x.name] = {"found": len(found)}
                out += found
            except Exception as e:
                self._asked[x.name] = {"error": repr(e)[:300]}
                log.info("%s %s: %r", x.name, canon.query_text, e)
        return sorted(out, key=lambda x: -x[1].value)

    def _answers(self, tried: list[dict]) -> dict[str, dict]:
        """What every web source did in this search, for «не нашёлся» to say why and for the tester's report."""
        out = {k: dict(v) for k, v in self._asked.items() if k in WEB_NAMES}
        for t in tried:
            k = (t.get("candidate") or {}).get("source")
            if k not in WEB_NAMES:
                continue
            a = out.setdefault(k, {})
            if t.get("error"):
                a["failed"] = a.get("failed", 0) + 1
                a["download_error"] = t["error"][:300]
            else:
                a["got"] = a.get("got", 0) + 1
        return out

    def _why_down(self, tried: list[dict]) -> list[str]:
        """`_down`, and the sources it knows nothing about: they failed at the search itself, or refused every file."""
        known, answers = [DRM] * bool(drm_url(tried)) + _down(tried), self._answers(tried)
        silent = _silent(answers)
        if not tried and self._net_fails and len(silent) == len(answers):  # the searches themselves got no answer
            known = [*known, NET_DOWN]
        if NET_DOWN in known:
            return known
        rest = [WEB_NAMES[k] for k in silent if not (k == "youtube" and YT_BLOCKED in known or k == "hitparad" and MIRROR_DOWN in known)]
        return known + ([f"не {'ответил' if len(rest) == 1 else 'ответили'} {' и '.join([', '.join(rest[:-1]), rest[-1]] if rest[1:] else rest)} — {LATER}"]
                        if rest else [])

    def _fallback(self, canon: Canon, out: Outcome, workdir: Path, query: str) -> Outcome | None:
        """The original was not found for sure (owner 2026-12-07: «пусть будет возможность согласиться на более
        низкокачественную версию»): the best version that is the same song — censored, of worse quality — or one we
        are not sure of. The ones downloaded by the search first, then those it did not even try for being «clean»."""
        def pick():
            ok = [x for x in self._have.values() if x[1].fallback and x[2].exists()]
            return max(ok, key=lambda x: (x[1].same >= AUTO, x[1].value), default=None)

        best = pick()
        if best is None or best[1].same < AUTO:
            failed = {cand_key(t["candidate"]) for t in out.tried if t.get("error")}
            rest = [c for c, pre in self._cands if pre.same >= AUTO and cand_key(c) not in self._have
                    and cand_key(c) not in failed and self._net_fails[c.source] < 2]
            for k, c in enumerate(rest[:3]):
                self._stage("download", "оригинала нет, беру другую версию")
                try:
                    path = ensure_playable(self._source(c.source).download(c, workdir / f"{30 + k}"))
                    ev = self.evidence(canon, path)
                    sc = score(canon, c, ev, query=query)
                except Exception as e:
                    out.tried.append({"candidate": c.to_json(), "error": repr(e)})
                    self._net_fails[c.source] += is_net_error(e)
                    continue
                out.tried.append({"candidate": c.to_json(), "score": sc.value, "reasons": sc.reasons,
                                  "fingerprint": ev.fingerprint_sim})
                self._have[cand_key(c)] = (c, sc, path, ev)
                if sc.same >= AUTO:
                    break
            best = pick()
        return Outcome(canon, best[0], best[1], best[2], best[3], out.tried) if best else None

    def _which_recording(self, canon: Canon, out: Outcome) -> tuple[Canon, float] | None:
        """A version short of sure (its fingerprint against the canon's preview is neither a match nor a mismatch)
        may be another release of the same song by the same artist (owner 2026-12-10: 17 SEVENTEEN «USB», the
        treepside remix single heard in full, got the album version — 0.63 to the single's preview, 0.98 to the
        album's — and came with the single's cover, outside the album). The other release's preview decides; its
        canon is returned (with the asked canon's extras), so the track lands where that recording belongs."""
        sim = out.evidence.fingerprint_sim if out.evidence else None
        if (sim is None or sim >= MATCH_SIM or out.staged is None or not canon.artists or not self.fps.fp.available
                or canon.source == "text"):
            return None
        try:
            local = self.fps.fp.compute(out.staged)
            if not local:
                return None
            best: tuple[str, float] | None = None
            checked = 0
            for c in self._releases_of_song(canon):
                if (str(c.source_id) == str(canon.deezer_id) or not c.preview or title_sim(c.title, canon.title) < 0.9
                        or artist_coverage(canon.artists[:1], c.artists) < 1):
                    continue
                checked += 1
                if checked > 4:
                    break
                pv = self.fps.preview(f"deezer:{c.source_id}", c.preview)
                if not pv or len(pv.raw) < 40:
                    continue
                s = correlate(local.raw, pv.raw, min_overlap=min(80, len(pv.raw)))[0]
                if s >= MATCH_SIM and s >= sim + 0.1 and (best is None or s > best[1]):
                    best = (str(c.source_id), s)
            if best is None:
                return None
            full = self.deezer.track(best[0])
            if full is None or not full.album:
                return None
            from dataclasses import replace

            other = replace(canon, title=full.title, artists=list(full.artists), duration_ms=full.duration_ms,
                            isrc=full.isrc, explicit=full.explicit, album=full.album, year=full.year,
                            deezer_id=str(full.source_id), preview=full.preview, cover_url=full.cover_url,
                            source="deezer", extra=dict(canon.extra))
            log.info("recording %s: the file is %s from «%s» (%.2f, asked %.2f)", canon.query_text, other.deezer_id,
                     other.album, best[1], sim)
            return other, best[1]
        except Exception as e:
            log.info("recording %s: %r", canon.query_text, e)
            return None

    def _releases_of_song(self, canon: Canon) -> list:
        """The song on the artist's other Deezer releases: the artist's discography (a search confuses names —
        «17 SEVENTEEN USB» finds only the K-pop group SEVENTEEN), then the search. Album requests are cached."""
        from ..metadata.sources import Candidate

        out, seen = [], set()
        base = Deezer.BASE
        tr = self.api.get_json(f"{base}/track/{canon.deezer_id}") or {} if canon.deezer_id else {}
        aid = (tr.get("artist") or {}).get("id")
        if aid:
            albums = ((self.api.get_json(f"{base}/artist/{aid}/albums", {"limit": 100}) or {}).get("data") or [])[:40]
            for a in albums:
                for d in (self.api.get_json(f"{base}/album/{a['id']}/tracks", {"limit": 100}) or {}).get("data") or []:
                    if d.get("id") in seen or title_sim(d.get("title_short") or d.get("title", ""), canon.title) < 0.9:
                        continue
                    seen.add(d.get("id"))
                    out.append(Candidate(source="deezer", source_id=str(d["id"]), title=d.get("title_short") or d["title"],
                                         artists=[(d.get("artist") or {}).get("name", "")],
                                         duration_ms=int(d.get("duration") or 0) * 1000, preview=d.get("preview")))
        out += [c for c in self.deezer.search(canon.artists[0], canon.search_title) if int(c.source_id) not in seen]
        return out

    def _drop_old_offers(self) -> None:
        with self.app.db.session() as s:
            for it in s.scalars(select(IngestItem).where(IngestItem.origin == "listen", IngestItem.status == "review",
                                                         IngestItem.updated_at < now_ms() - OFFER_MS)):
                shutil.rmtree(self.app.cfg.staging_dir / it.id, ignore_errors=True)
                it.status, it.staged_path = "rejected", None

    @staticmethod
    def _friend_ok(canon: Canon) -> bool:
        """A song with words that get muted needs versions to compare: there a friend's file is one of them."""
        x = canon.extra
        return (bool(canon.duration_ms and canon.preview) and canon.source != "text"
                and not any(x.get(k) for k in ("sensitive", "verify_file", "exclude", "edited")))

    def _from_friend(self, canon: Canon, workdir: Path, query: str) -> Outcome | None:
        """A friend has it: taken without searching the internet, but only when the audio itself is proved to be
        the asked recording (the fingerprint against the store's preview — a friend's tags may be wrong)."""
        src = next((x for x in self.sources if isinstance(x, Friends)), None)
        if src is None or not src.available():
            return None
        try:
            self._stage("search", "спрашиваю у друзей")
            found = [(c, score(canon, c, query=query)) for c in src.search(canon) if good_enough(c)]
            found = sorted((x for x in found if x[1].value >= AUTO), key=lambda x: -x[1].value)[:1]
            for c, _ in found:
                self._stage("download", f"беру у друга: {c.extra['who']}")
                path = ensure_playable(src.download(c, workdir / "0"))
                ev = self.evidence(canon, path)
                sc = score(canon, c, ev, query=query)
                if sc.value >= AUTO and (ev.fingerprint_sim or 0) >= 0.72 and not ev.fake_lossless:
                    sc.reasons.append(f"взято у друга: {c.extra['who']}")
                    return Outcome(canon, c, sc, path, ev, [{"candidate": c.to_json(), "score": sc.value,
                                   "reasons": sc.reasons, "fingerprint": ev.fingerprint_sim, "friend": True}])
        except Exception as e:
            log.info("friend %s: %r", canon.query_text, e)
        shutil.rmtree(workdir / "0", ignore_errors=True)  # the usual search starts its downloads from 0
        return None

    @staticmethod
    def _quick_ok(canon: Canon) -> bool:
        """A track the player is waiting for («Слушать целиком», owner 2026-12-06: N95 «LO-FUCKWORK 3» on Windows
        took long per track), with no words that get muted: nothing to compare, so the label's own YouTube Music
        upload is taken without waiting for every source (SoundCloud's search alone was 4–6 s)."""
        x = canon.extra
        if os.environ.get("HEARTH_LISTEN_QUICK") == "0":  # off: to compare / to rule it out when a track goes wrong
            return False
        return (x.get("listen_dz") is not None and not x.get("sensitive") and not x.get("verify_file")
                and not x.get("exclude") and not x.get("edited") and bool(canon.duration_ms))

    def _quick(self, canon: Canon, workdir: Path, query: str) -> Outcome | None:
        """The label's upload (YouTube Music «songs», same length ±2 s, a confident score by metadata) downloaded
        while the Deezer preview's fingerprint is fetched; accepted only with the full evidence ≥ AUTO (the
        fingerprint, the censorship check of an explicit song against the preview). Anything less → the full
        search, as before (None)."""
        yt = next((x for x in self.sources if isinstance(x, YouTubeMusic)), None)
        if yt is None or not yt.available():
            return None
        with ThreadPoolExecutor(3) as pool:
            # the reference sides of the evidence meanwhile: the preview fingerprint (cached) and, for an explicit
            # song, the preview file the censorship check compares with
            warm = pool.submit(self._warm_reference, canon, workdir)
            early = None
            try:
                found = yt.search_songs(canon)
                # flat results carry no artists / length: the full metadata of the 1–2 with the same title; the
                # first one downloads meanwhile (thrown away if its details say it is not the one: ~1.3 s saved)
                same = [c for c in found if title_sim(canon.title, c.title) >= 0.9][:2]
                if same:
                    early = (same[0].id, pool.submit(lambda c=same[0]: ensure_playable(yt.download(c, workdir / "0"))))
                found = [c for c in pool.map(yt.details, same)] if same else []
            except Exception:
                traceback.print_exc()
                return None
            pre = sorted(((c, score(canon, c, query=query)) for c in found), key=lambda x: -x[1].value)
            # YouTube Music «songs» are the labels' art tracks (official): one of the same length, sure by metadata
            pick = next(((c, s) for c, s in pre if s.value >= AUTO and c.official
                         and c.duration_ms and abs(c.duration_ms - canon.duration_ms) <= 2000), None)
            def drop_early() -> None:  # wait for the speculative download to end before removing its folder
                if early is not None:
                    try:
                        early[1].result()
                    except Exception:
                        pass
                    shutil.rmtree(workdir / "0", ignore_errors=True)

            if pick is None:
                drop_early()
                return None
            c = pick[0]
            try:
                if early is not None and early[0] == c.id:
                    path = early[1].result()
                else:
                    drop_early()
                    path = ensure_playable(yt.download(c, workdir / "0"))
                warm.result()
                ev = self.evidence(canon, path)
                sc = score(canon, c, ev, query=query)
            except Exception as e:
                log.info("quick %s: %r", canon.query_text, e)
                return None
        tried = [{"candidate": c.to_json(), "score": sc.value, "reasons": sc.reasons, "fingerprint": ev.fingerprint_sim,
                  "quick": True}]
        if sc.value < AUTO:
            shutil.rmtree(workdir / "0", ignore_errors=True)  # the full search starts its downloads from 0 again
            return None
        return Outcome(canon, c, sc, path, ev, tried)

    def _warm_reference(self, canon: Canon, workdir: Path) -> None:
        try:
            if canon.preview and self.fps.fp.available:
                self.fps.preview(_preview_key(canon), canon.preview)
            if canon.explicit:
                self._reference(canon, workdir)
        except Exception:
            traceback.print_exc()

    def _seed_library(self, canon: Canon, tried: list[dict], got: list) -> None:
        """Re-checking a track already in the library (2026-12-05): its own file is one of the compared versions,
        so a store edit that slipped in before is found and replaced (wordcheck)."""
        path = Path(canon.extra["verify_file"])
        if not path.exists():
            return
        c = AudioCandidate(source="library", id=str(canon.extra.get("verify_track") or path.name), title=canon.title,
                           artists=list(canon.artists), duration_ms=canon.duration_ms, official=True)
        try:
            ev = self.evidence(canon, path)
        except Exception:
            traceback.print_exc()
            return
        sc = score(canon, c, ev)
        tried.append({"candidate": c.to_json(), "score": sc.value, "reasons": sc.reasons, "fingerprint": ev.fingerprint_sim})
        got.append((c, sc, path, ev))

    def _direct(self, canon: Canon, workdir: Path) -> Outcome:
        """A track of a SoundCloud set the user opened (2026-12-05), or a YouTube video picked in «Поиск»
        (2026-12-17): the link is exact, nothing is guessed — the file only has to download and play."""
        d = canon.extra["direct"]
        c = AudioCandidate(source=d["source"], id=str(d["id"]), title=canon.title, artists=list(canon.artists),
                           duration_ms=canon.duration_ms, url=d["url"], official=True, extra={"url": d["url"]})
        try:
            with yt_anyway():  # picked by hand: tried even while YouTube is paused after a refusal
                path = ensure_playable(self._source(c.source).download(c, workdir / "0"))
            info = probe(path)
        except Exception as e:
            return Outcome(canon, c, Score(0.0, [f"не скачалось: {e!r}"[:200]]), None, None, [{"candidate": c.to_json(), "error": repr(e)}])
        s = Score(1.0, ["точная ссылка YouTube" if c.source == "youtube" else "точная ссылка SoundCloud"])
        ev = AudioEvidence(duration_ms=info.duration_ms)
        return Outcome(canon, c, s, path, ev, [{"candidate": c.to_json(), "score": 1.0, "reasons": s.reasons}])

    def _chosen(self, canon: Canon, d: dict, workdir: Path) -> Outcome:
        """The version the user picked or confirmed for this song (complaints.py): it only has to download."""
        c = complaints.candidate(d)
        try:
            self._stage("download", "скачиваю версию друга" if canon.extra.get("shared") else "скачиваю выбранную версию")
            with yt_anyway():  # picked by hand: tried even while YouTube is paused after a refusal
                path = ensure_playable(self._source(c.source).download(c, workdir / "0"))
            ev = AudioEvidence(duration_ms=probe(path).duration_ms)
            ev.speed = self._speed(canon, path, ev.duration_ms)  # picked by hand, still played at the right speed
            if canon.extra.get("shared") and c.duration_ms and abs(ev.duration_ms - c.duration_ms) > 4000:
                raise ValueError("not the length the sender has")  # replaced since, or a wrong link: searched as usual
        except Exception as e:
            shutil.rmtree(workdir / "0", ignore_errors=True)
            return Outcome(canon, c, Score(0.0, ["выбранная версия не скачалась"]), None, None,
                           [{"candidate": c.to_json(), "error": repr(e)}])
        s = Score(1.0, ["та же версия, что у друга" if canon.extra.get("shared") else "эту версию выбрал пользователь"])
        return Outcome(canon, c, s, path, ev, [{"candidate": c.to_json(), "score": 1.0, "reasons": s.reasons}])

    def _cross_check(self, canon: Canon, cands, workdir: Path, query: str, tried: list[dict], got: list):
        """The song has words labels mute: compare versions by voice (audiocheck.lost_words). A version that lost
        words another one kept is censored, whatever the Deezer preview says (it may carry the same edit).
        Owner 2026-12-05: «ищет, пока не найдёт» — not just two more from other sources: rounds of parallel
        downloads (first 2, then 3) until the best version lost nothing and stands against ≥ 2 others, or the
        candidates run out (≤ CROSS_MAX). Fan uploads / old mirrors / renamed originals («Опиум для никого»)
        go first: they are the likely uncensored ones. ~1–2 s CPU per compared pair, pairs are cached.
        `got`: [(candidate, score, path, evidence)] already downloaded and ≥ REVIEW. Returns the best after it."""
        from .scoring import longer_title, restored_words

        edited = bool(canon.extra.get("edited"))  # the store's audio is a re-sung edit (edit_marks)
        have = {cand_key(c) for c, *_ in got}
        used = {c.source for c, *_ in got}
        pool = [(c, pre) for c, pre in cands if pre.value >= REVIEW and cand_key(c) not in have]
        self._have.update({cand_key(x[0]): x for x in got})

        def next_batch(n: int) -> list[AudioCandidate]:
            # likely originals first: a fuller title than the store's, then (an edit known) not the store's own copy,
            # older uploads first
            pool.sort(key=lambda x: (not (restored_words(canon.title, x[0].title) or longer_title(canon.title, x[0].title)),
                                     edited and bool(x[0].extra.get("store_copy")), x[0].source in used,
                                     x[0].source != "hitparad",
                                     (x[0].extra.get("uploaded") or 4e9) if edited else 0, -x[1].value))
            out = []
            while pool and len(out) < n:
                c, _ = pool.pop(0)
                if self._net_fails[c.source] >= 2:  # it does not answer now
                    continue
                used.add(c.source)
                out.append(c)
            return out

        def fetch(k_c):
            k, c = k_c
            try:
                path = ensure_playable(self._source(c.source).download(c, workdir / f"{10 + k}"))
                ev = self.evidence(canon, path)
                return c, score(canon, c, ev, query=query), path, ev
            except Exception as e:
                return c, e, None, None

        wins = canon.extra.get("sensitive_win")
        if wins is None and canon.extra.get("sensitive_at"):  # canons from before the windows: a line ≈ 8 s
            wins = [[a, a + 8] for a in canon.extra["sensitive_at"]]
        windows = [(a, b) for a, b in wins] if wins else None  # None: no timings, every difference counts
        pairs: dict[tuple[int, int], Compared] = {}
        fetched = 0
        result = max(got, key=_rank) if got else None
        while True:
            self._stage("compare", f"проверяю цензуру: сравниваю {len(got)} версии" if len(got) >= 2 else "проверяю цензуру: скачиваю версии")
            if got and self._hurried():  # «Играть сейчас»: the best so far, re-checked later
                return result or max(got, key=_rank)
            if fetched == 0 and not got and pool:  # nothing downloaded yet: the best by score + 2 likely originals
                top = max(pool, key=lambda x: x[1].value)
                pool.remove(top)
                used.add(top[0].source)
                batch = [top[0], *next_batch(2)]
            else:
                batch = next_batch(2 if fetched == 0 else 3) if fetched < CROSS_MAX else []
            if batch:
                # downloads and their checks at the same time: network waits + ffmpeg in separate processes
                with ThreadPoolExecutor(len(batch)) as pool_x:
                    for c, sc, path, ev in pool_x.map(fetch, enumerate(batch, start=fetched)):
                        if isinstance(sc, Exception):
                            tried.append({"candidate": c.to_json(), "error": repr(sc)})
                            self._net_fails[c.source] += is_net_error(sc)
                            continue
                        self._have[cand_key(c)] = (c, sc, path, ev)
                        tried.append({"candidate": c.to_json(), "score": sc.value, "reasons": sc.reasons,
                                      "fingerprint": ev.fingerprint_sim, "cross_check": True,
                                      **({"speed": ev.speed} if ev.speed else {})})
                        if sc.value >= REVIEW:
                            got.append((c, sc, path, ev))
                fetched += len(batch)
            if len(got) < 2:
                if batch:
                    continue
                return max(got, key=_rank) if got else None
            todo = [(i, j) for i in range(len(got)) for j in range(i + 1, len(got)) if (i, j) not in pairs]

            def cmp(ij):
                try:
                    return ij, compare(got[ij[0]][2], got[ij[1]][2], min_corr=RESUNG_CORR if edited else MIN_CORR)
                except Exception:
                    traceback.print_exc()
                    return ij, Compared(0.0, 0.0)
            with ThreadPoolExecutor(min(4, max(1, len(todo)))) as pool_c:  # numpy + ffmpeg release the GIL
                pairs.update(pool_c.map(cmp, todo))
            vs = verdicts(len(got), pairs, windows)
            e_set, o_set, spots = (edit_groups(len(got), pairs, {k for k, g in enumerate(got) if g[0].extra.get("store_copy")},
                                               [g[0].extra.get("uploaded") for g in got])
                                   if edited else (set(), set(), {}))
            # the same recording at least once: a «clean» verdict against only other mixes / masters means nothing
            # (a different SoundCloud mix of «Барыга» with an equal score kept the loop going to 7 downloads)
            seen = {k for (i, j), pc in pairs.items() if pc.same_recording and not other_mix(pc, windows) for k in (i, j)}
            lost_by = {k for k, v in enumerate(vs) if v.lost}
            out = []
            for k, ((c, _, path, ev), v) in enumerate(zip(got, vs, strict=True)):
                words = [round(t, 1) for t in v.lost]
                ev.censor_holes = len(words)  # replaces the preview check: the preview may carry the edit too
                ev.censor_sensitive = len(words) if windows else 0  # with timings only lines with such words count
                ev.censor_unsure = len(v.unsure)
                ev.resung = spots.get(k, 0)
                ev.resung_original = k in o_set
                ev.words_ok = not v.lost and not v.unsure and (
                    k in o_set if edited else k in seen and bool(lost_by - {k} or len(got) >= 3))
                sc = score(canon, c, ev, query=query)
                for t in tried:
                    if (t.get("candidate") or {}).get("id") == c.id and (t.get("candidate") or {}).get("source") == c.source:
                        t.update(score=sc.value, reasons=sc.reasons, lost_words=words, unsure_words=[round(x, 1) for x in v.unsure],
                                 resung=ev.resung, same_recording=k in seen)
                out.append((c, sc, path, ev))
                self._have[cand_key(c)] = out[-1]
            # a version compared with no other copy of its recording proves nothing (9mice: a Finesse Music upload
            # of another master, 0.33 against all, came out «clean» and won over the artist's checked original)
            # equal: an untouched copy over a sped-up one — two fast copies of the same upload «prove» each other
            # (owner 2026-12-10, madk1d «последним летом»: 3 fast «madk1d» uploads beat 2 untouched re-uploads)
            r = max(range(len(out)), key=lambda k: (round(out[k][1].value, 3) - (0 if k in seen or edited else 0.1),
                                                    not out[k][3].speed, k in seen, out[k][3].fingerprint_sim or 0))
            result = out[r]
            if self._hurried():
                return result
            clean = result[3].censor_holes == 0 and result[3].censor_unsure == 0
            others_lost = any(x[3].censor_holes for x in out if x is not result)
            compared = r in seen
            if edited:  # the store sings other words: done only when a version that does not was found
                if r in o_set and clean:
                    return result
            elif clean and compared and (others_lost or len(got) >= 3):
                return result  # it kept every word, and it was checked against enough versions
            if not batch and (fetched >= CROSS_MAX or not pool):
                return result

    # ---- items ------------------------------------------------------------------------------------
    def _set(self, item_id: str, **fields) -> IngestItem:
        with self.app.db.session() as s:
            it = s.get(IngestItem, item_id)
            for k, v in fields.items():
                setattr(it, k, v)
            it.updated_at = now_ms()
        self.on_update(it)
        return it

    def run_item(self, item_id: str) -> IngestItem:
        self._item, self._was_hurried = item_id, False
        try:
            self._run_item(item_id)
            offers.settle(self.app, item_id)  # what waited in «Проверить» for the same song
            return self._set(item_id)
        finally:
            STAGE.pop(item_id, None)
            HURRY.discard(item_id)
            self._item = None

    def _run_item(self, item_id: str) -> IngestItem:
        with self.app.db.session() as s:
            it = s.get(IngestItem, item_id)
            query, canon_json, origin, replaces = it.query, it.canon_json, it.origin, it.replace_track_id
            settled = origin == "verify" and complaints.confirmed(s, it.replace_track_id or "")
        if settled:  # queued before the user said which version is right
            return self._set(item_id, status="rejected")
        try:
            self._set(item_id, status="resolving")
            canon = Canon.from_json(canon_json) if canon_json else self.resolve(query)
            if canon is None:
                return self._set(item_id, status="not_found", reasons_json=["не понял, какой это трек: напиши «Исполнитель - Название» или выбери из списка"])
            if origin == "listen" and (gone := canon.extra.get("refetch")):  # a library track without its file (library/refetch.py)
                self._stage("restore", "ищу пропавший файл")
                how = refetch.bring_back(self.app, gone)
                if how == "here":
                    # no track_id: this search did not bring the file (complaints._installed looks for the one that did)
                    return self._set(item_id, status="done", reasons_json=["файл вернулся на место"])
                canon.extra["swap"] = how == "swap"
            if not canon.extra.get("direct"):  # an exact link has nothing to complete or compare
                canon = self.complete(canon)
            if canon.extra.get("asked") and not canon.extra.get("sensitive"):
                # no such words in the lyrics, or no lyrics: compared all the same, but only told, not replaced
                canon.extra.update(sensitive=True, only_tell=True)
            complaints.apply_memory(self.app, canon, origin)

            def in_library() -> str | None:
                if origin not in ("search", "spotify", "csv") or replaces or canon.extra.get("again"):
                    return None
                with self.app.db.session() as s:
                    return same_song(s, self.app.user_id, canon.title, canon.artists, canon.duration_ms or 0, canon.isrc, canon.deezer_id,
                                     lambda f: not f.deleted and (self.app.cfg.lib_root / f.path_rel).exists())

            def already() -> IngestItem | None:
                if have := in_library():
                    self._to_playlist(canon, have)
                    # in replace_track_id, not track_id: that one means «brought by this search», and «Удалить
                    # добавленное» / «Не тот трек» would delete the user's own track
                    return self._set(item_id, status="done", canon_json=canon.to_json(), replace_track_id=have,
                                     candidate_json={"already": have}, reasons_json=["такая песня уже есть в библиотеке"])
                return None

            if done := already():
                return done
            self._set(item_id, status="searching", canon_json=canon.to_json())
            workdir = self.app.cfg.staging_dir / item_id
            if origin == "complaint":
                return complaints.run(self, item_id, canon, query, workdir)
            out = self.find(canon, workdir, query=query)
            kind = None
            if origin in offers.ASKED and (done := already()):  # the offer that waited was taken while this one searched
                shutil.rmtree(workdir, ignore_errors=True)
                return done
            mode = self.app.cfg.listen_fallback
            if (origin in ("listen", "search", "spotify", "csv") and mode != "skip" and not canon.extra.get("direct")
                    and (out.staged is None or out.score is None or out.score.value < AUTO)
                    and (fb := self._fallback(canon, out, workdir, query)) is not None):
                out, kind = fb, fb.score.fallback if fb.score.value < AUTO else None
            other = None
            # a source that refused us may have had the asked version (owner 2026-12-11: the USB remix is only on
            # YouTube, which answered «not a bot»; SoundCloud's copies are DRM): said, and searched again later
            down = [r for r in _down(out.tried) if r not in out.score.reasons] if kind else []
            if kind and not down and any("YouTubeBlocked" in (t.get("error") or "") for t in out.tried):
                down = [YT_BLOCKED]
            if down:
                out.score.reasons[:0] = down
            if out.score is not None and out.score.value < AUTO:  # told; `down` alone decides on searching again by itself
                out.score.reasons[:0] = [r for r in self._why_down(out.tried) if r not in out.score.reasons]
            if kind == "unsure" and (found := self._which_recording(canon, out)) is not None:
                other, sim = found
                kind = "other"
                out.score.reasons.insert(0, f"это запись с «{other.album}» (отпечаток {sim:.2f}), а не «{canon.title}» "
                                            f"с «{canon.album}» — ляжет в библиотеку как она")
            if not kind and (out.best is None or out.score is None or out.score.value < REVIEW or out.staged is None):
                shutil.rmtree(workdir, ignore_errors=True)
                reasons = out.score.reasons if out.score else ["нет подходящих кандидатов в источниках"]
                reasons = list(dict.fromkeys([*self._why_down(out.tried), *reasons]))
                with self.app.db.session() as s:
                    no = len(offers.refused(s, canon)) if origin in offers.ASKED else 0
                if no:
                    reasons.append(f"отклонённые тобой версии ({no}) не предлагаю")
                return self._set(item_id, status="not_found", score=out.score.value if out.score else None,
                                 reasons_json=reasons, candidate_json={"tried": out.tried, "sources": self._answers(out.tried),
                                                                       **({"refused": no} if no else {})})
            cand = {**out.best.to_json(), "tried": out.tried, "sources": self._answers(out.tried), "fingerprint": out.evidence.fingerprint_sim if out.evidence else None,
                    **({"speed": out.evidence.speed} if out.evidence and out.evidence.speed else {}),
                    # cut short by «Играть сейчас»: not checked under the current rules — the next listen re-checks it
                    "check_v": CHECK_V if any(t.get("cross_check") for t in out.tried) and not self._was_hurried else None,
                    **({"hurried": True} if self._was_hurried else {}),
                    **({"fallback": kind} if kind else {}),
                    **({"recording": other.to_json()} if other is not None else {}),
                    **({"down": down[0]} if kind and down else {})}
            self._set(item_id, score=out.score.value, reasons_json=out.score.reasons, candidate_json=cand,
                      staged_path=str(out.staged))
            if origin == "verify":
                return self._verified(item_id, canon, out, workdir)
            # a song only Genius knows, asked to be heard now: there is nothing to check its sound by, so the same name by the same
            # artist is enough — it goes to the cache, the listener hears what it is before keeping it
            if (origin == "listen" and canon.extra.get("genius_id") and canon.artists and _title_key(out.best.title) == _title_key(canon.title)
                    and name_key(canon.artists[0]) in {name_key(a) for a in out.best.artists}):
                return self.accept(item_id)
            if out.score.value >= AUTO and canon.source != "text":
                if canon.extra.get("swap") and not kind:  # the original again, not a worse version: the track's file
                    self._set(item_id, replace_track_id=canon.extra["refetch"])
                done = self.accept(item_id)
                if canon.extra.get("defer_check") and done.track_id:
                    queue_verify(self.app, canon, done.track_id, cand_key(out.best), out.score.value)
                return done
            if origin == "listen" and kind:  # only a worse version: play it at once or ask, as set in «Настройки»
                if mode == "play" and kind not in ASK_KINDS:
                    return self.accept(item_id)
                self._drop_old_offers()
                return self._set(item_id, status="review")
            # a canon from the query text alone (nothing on Deezer) cannot be verified by audio: the user decides
            if origin in ("flow", "listen"):  # «Поток» / an album heard in full never ask: only confident finds
                shutil.rmtree(workdir, ignore_errors=True)
                return self._set(item_id, status="not_found", staged_path=None,
                                 reasons_json=list(dict.fromkeys([*_down(out.tried), *out.score.reasons, ONLY_SURE])))
            return self._set(item_id, status="review")
        except Exception as e:
            traceback.print_exc()
            if origin == "complaint":
                complaints.failed(self.app, item_id, e)
            return self._set(item_id, status="failed", error=repr(e))

    def _verified(self, item_id: str, canon: Canon, out: Outcome, workdir: Path) -> IngestItem:
        """The background half of a search (2026-12-05): versions compared for muted words; a better one than the
        imported file replaces it under the same track (likes, plays, playlists stay)."""
        have, have_score = canon.extra.get("verify_of"), canon.extra.get("verify_score") or 0
        if canon.extra.get("verify_file"):  # the library's own file was compared: replace it only if it lost words
            own = next((t for t in out.tried if (t.get("candidate") or {}).get("source") == "library"), None)
            best_t = next((t for t in reversed(out.tried) if "score" in t and cand_key(t["candidate"]) == cand_key(out.best)), {})
            if own is None or canon.extra.get("only_tell") or not own.get("lost_words") or best_t.get("lost_words") or best_t.get("unsure_words") \
                    or out.best.source == "library":
                shutil.rmtree(workdir, ignore_errors=True)
                why = "проверено: в файле библиотеки слова на месте" if own and not own.get("lost_words") else \
                    "не с чем сравнить или лучшая версия не чище"
                return self._set(item_id, status="done", staged_path=None, reasons_json=[why, *out.score.reasons])
            log.info("verify %s: library file lost %s, %s replaces it", canon.query_text, own["lost_words"], cand_key(out.best))
            return self.accept(item_id)
        # the imported version as the comparison scored it (muted words lower it), else its score at import
        have_score = next((t["score"] for t in out.tried if "score" in t and cand_key(t["candidate"]) == have), have_score)
        with self.app.db.session() as s:
            t = s.get(IngestItem, item_id)
            tr = s.get(Track, t.replace_track_id) if t.replace_track_id else None
            alive = tr is not None and not tr.deleted
        if not alive or cand_key(out.best) == have or out.score.value <= have_score + 0.05:
            shutil.rmtree(workdir, ignore_errors=True)
            why = "трек удалён" if not alive else "проверено: другие версии не лучше"
            return self._set(item_id, status="done", staged_path=None, reasons_json=[why, *out.score.reasons])
        log.info("verify %s: %s replaces %s (%.2f > %.2f)", canon.query_text, cand_key(out.best), have,
                 out.score.value, have_score)
        return self.accept(item_id)

    def _to_playlist(self, canon: Canon, track_id: str) -> None:
        """Asked for by «Добавить к себе» on a friend's playlist: to its place there."""
        if where := canon.extra.get("playlist"):
            from .. import shared

            shared.put(self.app, where, track_id)

    def accept(self, item_id: str) -> IngestItem:
        """Import the staged file with the canon's metadata (or swap the file of an existing track)."""
        with self.app.db.session() as s:
            it = s.get(IngestItem, item_id)
            canon = Canon.from_json(it.canon_json)
            staged = Path(it.staged_path) if it.staged_path else None
            cand = it.candidate_json or {}
            if cand.get("recording"):  # the file is another release of the song (_which_recording): its metadata
                canon = Canon.from_json(cand["recording"])
            replace_id, origin = it.replace_track_id, it.origin
            conf = it.score
            preview = it.origin in ("flow", "listen")  # into the «Поток» cache, not the library
            if it.origin == "complaint":  # where the track is; gone meanwhile = into the cache again
                t = s.get(Track, replace_id) if replace_id else None
                alive = t is not None and not t.deleted
                replace_id, preview = (replace_id, t.preview) if alive else (None, True)
            elif it.origin == "listen" and replace_id:  # a library track gets its file again, unless deleted meanwhile
                t = s.get(Track, replace_id)
                alive = t is not None and not t.deleted
                replace_id, preview = (replace_id, t.preview) if alive else (None, True)
            elif it.origin == "verify" and replace_id and (t := s.get(Track, replace_id)) is not None:
                preview = t.preview  # a checked «Поток» find stays in the cache
        if staged is None or not staged.exists():
            return self._set(item_id, status="failed", error="staged file is missing")
        from .speedcheck import Speed

        sp = Speed.from_json(cand.get("speed"))
        rate = sp.rate if sp is not None and sp.kind == "pitch" else None
        tempo = sp.rate if sp is not None and sp.kind == "tempo" else None
        track_id = self.import_file(staged, canon, conf or 0, replace_id, preview=preview, play_rate=rate, play_tempo=tempo)
        if origin == "search":
            self._to_playlist(canon, track_id)
        if cand.get("source") == "friend" and self.app.friends is not None:
            self.app.friends.count_got(cand["extra"]["friend"])
        if cand.get("source") == "inbox":
            Path(cand["extra"]["path"]).unlink(missing_ok=True)
        shutil.rmtree(staged.parent.parent if staged.parent.name.isdigit() else staged.parent, ignore_errors=True)
        if not preview:  # a «Поток» find gets MBID / lyrics once it joins the library (cache.promote)
            try:
                Matcher(self.app).enrich(track_id)  # MBID + synced lyrics
            except Exception:
                traceback.print_exc()
        return self._set(item_id, status="done", track_id=track_id, staged_path=None)

    def import_file(self, path: Path, canon: Canon, confidence: float, replace_track_id: str | None = None,
                    preview: bool = False, play_rate: float | None = None, play_tempo: float | None = None) -> str:
        """preview=True: a «Поток» find — into the local cache, not the library (recs/cache.py). play_rate: the file
        is sped up (speedcheck), played at that speed; play_tempo: sped up with the pitch kept, served stretched
        (library/tempofix.py). The track's length is the length it plays for."""
        from ..recs import cache

        app = self.app
        if preview and not replace_track_id and canon.deezer_id:
            # one song, one track: two lanes (the «Поток» buffer and «Слушать», 35 s apart) fetched the same song
            # and both copies landed in the cache — later both joined the library (owner 2026-12-22, THRILL PILL)
            with ALBUM_LOCK, app.db.session() as s:
                twin = s.scalar(select(Track.id).where(Track.user_id == app.user_id, Track.deleted.is_(False),
                                                       Track.merged_into.is_(None),
                                                       Track.deezer_id == int(canon.deezer_id))
                                .order_by(Track.preview.asc()).limit(1))
            if twin:
                return twin
        info = probe(path)
        ext = "flac" if info.needs_flac else info.format
        album_artists = canon.extra.get("album_artists") or canon.artists[:1] or ["Unknown Artist"]
        rel = library_path(album_artists[0], canon.album or canon.title, None, canon.title, ext)
        if (app.cfg.lib_root / rel).exists():
            rel = f"{rel.rsplit('.', 1)[0]} [{uuid7()[-8:]}].{ext}"  # another version of the song lives there: keep it
        lib_rel = rel
        if preview:
            app.cfg.flow_cache_dir.mkdir(parents=True, exist_ok=True)
            rel = str((app.cfg.flow_cache_dir / f"{uuid7()}.{ext}").resolve())  # absolute: lib_root / rel == rel
        dst = app.cfg.lib_root / rel
        if info.needs_flac:
            to_flac(path, dst)  # ALAC/WAV -> FLAC losslessly
        else:
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(path, dst)  # stored as delivered: lossy is never re-encoded
        h = audio_hash(dst)
        info = probe(dst)
        spare = None if canon.cover_url or replace_track_id else self._genius_cover(canon)  # before the DB is taken
        genre = None
        if canon.deezer_id:
            try:
                genre = deezer_genre(self.api, canon.deezer_id)
            except Exception:
                genre = None
        fix = play_rate or play_tempo
        heard_ms = int(info.duration_ms / fix) if fix else info.duration_ms
        markers = version_markers(canon.title)
        vt = next((MARKER_TO_VERSION[m] for m in markers if m in MARKER_TO_VERSION), "original")
        with ALBUM_LOCK, app.db.session() as s:
            w = app.local_writer(s) if preview else app.writer(s)
            f = s.get(File, h)
            if f is None:
                w.create(File, sha256_audio=h, size=dst.stat().st_size, format=ext, codec=info.codec,
                         bitrate=info.bitrate, sample_rate=info.sample_rate, lossless=info.lossless,
                         duration_ms=info.duration_ms, path_rel=rel, added_at=now_ms(), play_rate=play_rate,
                         play_tempo=play_tempo)
            else:
                if fix and (f.play_rate, f.play_tempo) != (play_rate, play_tempo):  # came again, now known to be sped up
                    w.update(f, play_rate=play_rate, play_tempo=play_tempo)
                if dst != app.cfg.lib_root / f.path_rel:
                    if not (app.cfg.lib_root / f.path_rel).exists():
                        # its track was deleted once, and the file with it: it lives here now. A copy fetched for
                        # the «Поток» cache goes to the library path — the row is shared, a cache path means nothing
                        # elsewhere (owner 2026-12-11: «Включить» kept nothing, the track could not start)
                        if preview and is_published(s, f):
                            (app.cfg.lib_root / lib_rel).parent.mkdir(parents=True, exist_ok=True)
                            shutil.move(dst, app.cfg.lib_root / lib_rel)
                            w.update(f, path_rel=lib_rel)
                        else:
                            w.update(f, path_rel=rel)
                    else:
                        dst.unlink(missing_ok=True)  # we already have this very file
            if replace_track_id:
                # quality upgrade / version swap: same track id, stats, likes and playlist places; new file
                t = s.get(Track, replace_track_id)
                was = t.file_hash
                w.update(t, file_hash=h, duration_ms=heard_ms, explicit=canon.explicit,
                         version_type=vt, isrc=canon.isrc or t.isrc)
                if preview:
                    cache.swapped(app, s, t, was)
                return t.id
            existing = s.scalar(select(Track).where(Track.user_id == app.user_id, Track.file_hash == h,
                                                    Track.deleted.is_(False)))
            if existing:
                if existing.preview and not preview:  # found via search while it sat in the «Поток» cache
                    return cache.promote_in(app, s, existing, w) or existing.id
                return existing.id
            album = find_or_create_album(s, w, app.user_id, canon.album or canon.title, album_artists, canon.year)
            palette = None
            if (canon.cover_url or spare) and not album.cover_file_hash:
                data = spare or (_yt_cover(self.api, canon) if _yt_note(canon) else self.api.get_bytes(canon.cover_url))
                cover = store_cover(s, w, app.cfg.covers_dir, data, "genius" if spare else "deezer") if data else None
                if cover:
                    w.update(album, cover_file_hash=cover.hash)
                    palette = cover.palette_json
            elif album.cover_file_hash and (cover := s.get(Cover, album.cover_file_hash)) is not None:
                palette = cover.palette_json  # the album's next tracks: its cover is already there (2026-12-12)
            t = w.create(Track, id=uuid7(), user_id=app.user_id, file_hash=h, title=canon.title,
                         artists_json=canon_artists(s, app.user_id, canon.artists), album_id=album.id, duration_ms=heard_ms,
                         isrc=canon.isrc, explicit=canon.explicit, version_type=vt,
                         deezer_id=int(canon.deezer_id) if canon.deezer_id else None,
                         palette_json=palette, match_status="auto", match_confidence=confidence, added_at=now_ms(),
                         genre=genre, match_note=_yt_note(canon),
                         preview=preview)
            if preview:
                cache.register(s, t, dst.stat().st_size if dst.exists() else 0)
            return t.id

    def reject(self, item_id: str) -> IngestItem:
        """«Отклонить»: this version is not offered for this song again. Its file stays for «Вернуть» (offers.tidy)."""
        with self.app.db.session() as s:
            offers.refuse(s, s.get(IngestItem, item_id))
        return self._set(item_id, status="rejected")


def cand_key(c) -> str:
    d = c if isinstance(c, dict) else c.to_json()
    return f"{d.get('source')}:{d.get('id')}"


def new_item(app: App, query: str, origin: str = "search", canon: Canon | None = None,
             replace_track_id: str | None = None, status: str = "queued", asked_at: int | None = None) -> str:
    """`asked_at`: one value for all the tracks of one request (an album, a CSV); by default, now."""
    now = now_ms()
    # «Проверить на цензуру» on one track is a request like any other (asked_at given), the rest of «verify» is not
    # and so is the first track of a wave somebody is waiting for (recs/engine.fill_buffer, urgent)
    asked = 0 if origin == "listen" or origin in ("flow", "verify") and not asked_at else min(asked_at or now, now)
    with app.db.session() as s:
        it = IngestItem(id=uuid7(), user_id=app.user_id, query=query, origin=origin,
                        canon_json=canon.to_json() if canon else None, status=status,
                        replace_track_id=replace_track_id, created_at=now, updated_at=now, asked_at=asked)
        s.add(it)
        return it.id


def queue_verify(app: App, canon: Canon, track_id: str, have: str | None, have_score: float) -> str:
    """Compare versions of a just-imported song in the background (muted words; ingest worker runs it last)."""
    c = Canon.from_json(canon.to_json())
    c.extra.pop("defer_check", None)
    c.extra.pop("listen_dz", None)
    c.extra.update(verify_of=have, verify_score=have_score)
    return new_item(app, c.query_text, origin="verify", canon=c, replace_track_id=track_id)


def queue_censor_check(app: App, track_id: str, listen: bool = False, asked: bool = False) -> str | None:
    """Re-check a library track for censorship: its file against versions from the sources (origin «verify»,
    the worker runs it after everything else; `asked`: the user waits for the answer, it goes like a search).
    None when the track has no file here."""
    with app.db.session() as s:
        t = s.get(Track, track_id)
        f = s.get(File, t.file_hash) if t is not None and t.file_hash else None
        if f is None or f.deleted:
            return None
        path = app.cfg.lib_root / f.path_rel
    if not path.exists():
        return None
    c = canon_from_track(app, track_id)
    c.extra.update(verify_file=str(path), verify_track=track_id, verify_of=f"library:{track_id}")
    if listen:  # a track being heard: the listen lane takes it when it is free (worker._next)
        c.extra["listen_recheck"] = True
    if asked:
        c.extra["asked"] = True
    return new_item(app, c.query_text, origin="verify", canon=c, replace_track_id=track_id, asked_at=now_ms() if asked else None)


def check_result(it: IngestItem) -> dict:
    """What «Проверить на цензуру» of one track has to say (the card in the app). result:
    waiting | checking | replaced | lost (words are missing, nothing better found) | unsure | clean | unknown
    (nothing to compare with) | settled (the user chose the version themselves) | failed."""
    tried = (it.candidate_json or {}).get("tried") or []
    own = next((t for t in tried if (t.get("candidate") or {}).get("source") == "library"), {})
    lost, unsure = own.get("lost_words") or [], own.get("unsure_words") or []
    at = (lost or unsure or [None])[0]
    out = {"lost": len(lost) or own.get("resung") or 0, "at_ms": round(at * 1000) if at is not None else None, "reason": None,
           "compared": sum(1 for t in tried if t.get("same_recording") and t is not own)}
    if it.status in ("queued", "resolving", "searching", "downloading"):
        return {**out, "result": "waiting" if it.status == "queued" else "checking"}
    if it.status == "rejected":
        return {**out, "result": "settled"}
    if it.status == "failed":
        return {**out, "result": "failed"}
    if it.status == "done" and it.track_id:
        return {**out, "result": "replaced"}
    if out["lost"]:
        return {**out, "result": "lost"}
    if own.get("same_recording"):  # compared with another copy of this very recording
        return {**out, "result": "unsure" if unsure else "clean"}
    down = _down(tried) or [r for r in it.reasons_json or [] if r == NET_DOWN]
    return {**out, "result": "unknown", "reason": down[0] if down else None}


def needs_censor_check(s, track_id: str) -> bool:
    """The track's song has swear / drug words (its lyrics, or what the ingest found) and its file was not compared
    under the current rules (CHECK_V), and no check of it is waiting."""
    from ..db.models import Lyrics

    if complaints.confirmed(s, track_id):  # the user listened to it: their word, not the check's
        return False
    items = s.scalars(select(IngestItem).where((IngestItem.track_id == track_id) | (IngestItem.replace_track_id == track_id))).all()
    if any(i.origin == "verify" and i.status in ("queued", "resolving", "searching", "downloading") for i in items):
        return False
    if any(((i.candidate_json or {}).get("check_v") or 0) >= CHECK_V and i.status == "done" for i in items):
        return False
    if any((i.canon_json or {}).get("extra", {}).get("sensitive") for i in items):
        return True
    lrc = s.scalar(select(Lyrics.lrc_text).where(Lyrics.track_id == track_id))
    return bool(lrc and sensitive_windows(lrc, lrc)[0])


def canon_from_track(app: App, track_id: str) -> Canon:
    with app.db.session() as s:
        t = s.get(Track, track_id)
        a = s.get(Album, t.album_id) if t.album_id else None
        return Canon(title=t.title, artists=list(t.artists_json), duration_ms=t.duration_ms, isrc=t.isrc,
                     explicit=t.explicit, album=a.title if a else None, year=a.year if a else None,
                     deezer_id=str(t.deezer_id) if t.deezer_id else None, source="library")
