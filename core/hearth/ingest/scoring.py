"""Originality & quality scoring of audio candidates (SPEC §6.4). Every rule adds a signed contribution
and a human-readable reason; the result is clamped to 0..1.

  >= AUTO (0.8)  -> added to the library
  >= REVIEW (0.5) -> «Проверить» with the reasons shown
  below          -> "not found"

False positives are worse than misses: anything that suggests a different version is a strong minus.
Weights live in WEIGHTS so `hearth eval search` runs can compare them."""

from __future__ import annotations

import re
from dataclasses import dataclass, field

from ..library.tags import split_artists
from ..metadata.normalize import artist_coverage, artist_sim, norm_title, title_sim, version_markers
from .canon import Canon
from .sources.base import AudioCandidate

AUTO = 0.8
REVIEW = 0.5

WEIGHTS = {
    "base": 0.35,
    "title": 0.20,  # × title similarity above 0.6
    "fingerprint_match": 0.35,
    "fingerprint_mismatch": -0.6,
    "isrc_match": 0.3,
    "duration_ok": 0.15,  # within ±2 s
    "duration_near": -0.08,  # 2-5 s
    "duration_far": -0.45,  # > 5 s
    "title_restored": 0.08,
    "artists_all": 0.12,
    "artist_missing": -0.45,
    "version_marker": -0.6,
    "clean_marker": -0.6,  # the same song, marked clean / censored / radio edit
    "explicit_match": 0.05,
    "clean_when_explicit": -0.6,
    "official": 0.08,
    "clip": -0.05,
    "quality_high": 0.05,  # ≥ 256 kbps or lossless
    "quality_low": -0.1,  # < 160 kbps
    "fake_lossless": -0.5,
    "censor_suspect": -0.15,
    "censored_vs_ref": -0.5,  # ≥ 2 muted / bleeped words against the explicit preview
    "censor_ref_one": -0.15,  # one: could be a different master's detail
    "speed_fixed": 0.0,  # sped up with the pitch: undone by playing slower — after the cap: SPEED_FIXED_LESS
    "speed_tempo": 0.0,  # sped up, pitch kept: undone by a stretched copy (library/tempofix.py) — after the cap
}
SPEED_FIXED_LESS = 0.1  # below an untouched copy, still AUTO: the file is the recording, only faster


# what makes a version worse, not another song: without these a score says only «is it the asked recording»
CENSORED = {"clean_marker", "clean_when_explicit", "censor_suspect", "censored_vs_ref", "censor_ref_one"}
LOW_QUALITY = {"quality_low", "fake_lossless"}
_CLEAN = {"clean", "edited", "censored", "radio edit"}


@dataclass
class Score:
    value: float
    reasons: list[str] = field(default_factory=list)
    signals: dict[str, float] = field(default_factory=dict)
    same: float = 0.0  # the score without censorship / quality minuses

    @property
    def fallback(self) -> str | None:
        """What is wrong with a version short of AUTO, if it may be offered in place of the original (owner 2026-12-07):
        «censored» / «quality» = surely the asked song; «unsure» = may be another recording; None = not to be offered."""
        if self.same >= AUTO:
            return "censored" if CENSORED & self.signals.keys() else "quality" if LOW_QUALITY & self.signals.keys() else "unsure"
        return "unsure" if self.value >= REVIEW else None

    @property
    def verdict(self) -> str:
        return "auto" if self.value >= AUTO else "review" if self.value >= REVIEW else "reject"


@dataclass
class AudioEvidence:
    """Facts known only after downloading the candidate."""

    fingerprint_sim: float | None = None  # vs the canon's preview / AcoustID (None = unknown)
    isrc: str | None = None
    duration_ms: int | None = None
    fake_lossless: bool = False
    censor_gaps: int = 0
    censor_holes: int = 0  # muted / bleeped words vs the explicit Deezer preview or other versions (lost_words)
    censor_sensitive: int = 0  # of those, how many fall on a lyrics line with a swear / drug word
    censor_unsure: int = 0  # words that differ from another version, side not decided yet (wordcheck.verdicts)
    resung: int = 0  # the store's re-sung edit: spots where it sings other words than the original (edit_groups)
    resung_original: bool = False  # …and this one is the original against it
    words_ok: bool = False  # compared with enough other versions: it kept every word (_cross_check)
    speed: dict | None = None  # speedcheck.Speed.to_json(): the original sped up / slowed; None = as is or unknown


def restored_words(store_title: str, cand_title: str) -> list[str]:
    """Words a candidate's title has over the store's that are what labels cut (drugs, swearing): the store
    renamed the release (2026-12-05: Агата Кристи «Опиум» is «Для никого» on Deezer, «Опиум для никого» →
    «Для никого»). [] when the titles differ otherwise."""
    from .pipeline import _DRUGS, _SWEAR

    a = re.findall(r"\w+", store_title.casefold())
    b = re.findall(r"\w+", cand_title.casefold())
    extra = [w for w in b if w not in a]
    if not a or not set(a) <= set(b) or not extra:
        return []
    cut = [w for w in extra if _DRUGS.search(w) or _SWEAR.search(w)]
    return cut if len(cut) == len(extra) else []


_PLUS = re.compile(r"\s\+\s*[^\s()\[\]]+(?:\s*[&,]\s*[^\s()\[\]]+)*")


def upload_title(t: str) -> str:
    """An upload's title without the feat written as «+name» (SoundCloud: «шофёр +eelijahh (fumiko!) [на всех
    площадках]»); brackets are dropped by norm_title already."""
    return _PLUS.sub(" ", t).strip() or t


def longer_title(store_title: str, cand_title: str) -> bool:
    """The candidate's title is the store's plus one or two words after it, none of them a version marker."""
    a, b = norm_title(store_title).split(), norm_title(upload_title(cand_title)).split()
    extra = b[len(a):]
    return (bool(a) and b[:len(a)] == a and 1 <= len(extra) <= 2 and not version_markers(" ".join(extra))
            and not set(extra) & _NOT_A_NAME)


_NOT_A_NAME = {"v1", "v2", "v3", "demo", "snippet", "leak", "version", "ver", "edit", "prod", "remastered", "remaster",
               "intro", "outro", "pt", "part", "2", "3", "ii", "iii"}


def score(canon: Canon, c: AudioCandidate, ev: AudioEvidence | None = None, query: str = "",
          w: dict[str, float] = WEIGHTS) -> Score:
    s = Score(w["base"])

    def add(key: str, reason: str | None = None, k: float = 1.0) -> None:
        v = w[key] * k
        s.value += v
        s.signals[key] = s.signals.get(key, 0) + v
        if reason:
            s.reasons.append(reason)

    ev = ev or AudioEvidence()
    ts = max(title_sim(canon.title, c.title), title_sim(canon.title, upload_title(c.title)))
    cut = restored_words(canon.title, c.title)
    if cut:  # the store's title is the edit («Для никого» ← «Опиум для никого»): this one is the original
        ts = 1.0
        add("title_restored", f"оригинальное название: в магазине вырезано «{' '.join(cut)}»")
    elif (ts < 0.85 and longer_title(canon.title, c.title)
          and artist_coverage(canon.artists[:1], [x for a in c.artists for x in split_artists(a)]) == 1):
        # the store shortened it (2026-12-06: Kai Angel «KYLIE MINOGUE» is «KYLIE» on Deezer — with the words
        # muted): the same artist's upload under the full name is a likely original. Short of AUTO on its own:
        # the fingerprint against the Deezer preview decides
        ts = 0.85
        s.reasons.append(f"полное название: «{c.title}», в магазине — «{canon.title}»")
    add("title", None if ts >= 0.85 else f"название похоже на {ts:.0%}", max(0.0, (ts - 0.6) / 0.4))
    cap = 0.3 if ts < 0.6 else 1.0  # another title: whatever else matches (applied at the end — it used to be
    # applied here, and length + artist + «official» lifted «i hate fashion shows» for «KYLIE» back to 0.65)

    # audio identity. A sped-up copy matched the preview once undone: that is the recording, whatever the
    # fingerprint of the fast file says (madk1d «последним летом» ×1.016: 0.80)
    from .speedcheck import Speed

    sp = Speed.from_json(ev.speed)
    if sp is not None:
        add("fingerprint_match", None)
        kind = "вместе с тоном" if sp.kind == "pitch" else "тон сохранён"
        add("speed_fixed" if sp.kind == "pitch" else "speed_tempo",
            f"{'ускорена' if sp.pct > 0 else 'замедлена'} на {abs(sp.pct):.1f} % ({kind}), играет с поправкой "
            f"(похожесть {sp.before:.2f} → {sp.after:.2f})")
    elif ev.fingerprint_sim is not None:
        if ev.fingerprint_sim >= 0.72:
            add("fingerprint_match", f"отпечаток совпал с каноном ({ev.fingerprint_sim:.2f})")
        elif ev.fingerprint_sim < 0.62:
            add("fingerprint_mismatch", f"отпечаток не совпал с каноном ({ev.fingerprint_sim:.2f})")
    isrc = ev.isrc or c.extra.get("isrc")
    if isrc and canon.isrc and isrc.upper() == canon.isrc.upper():
        add("isrc_match", "ISRC совпадает")

    # duration
    dur = ev.duration_ms or c.duration_ms
    if sp is not None and dur:
        dur = int(dur / sp.rate)  # the length it plays for
    if canon.duration_ms and dur:
        d = abs(dur - canon.duration_ms) / 1000
        if d <= 2:
            add("duration_ok")
        elif d <= 5:
            add("duration_near", f"длительность отличается на {d:.1f} с")
        else:
            pct = (canon.duration_ms / dur - 1) * 100
            kind = "ускорена" if pct > 0 else "замедлена"
            add("duration_far", f"длительность отличается на {d:.0f} с"
                + (f" (похоже, {kind} на {abs(pct):.0f}%)" if ts >= 0.85 and 3 <= abs(pct) <= 12 else ""))

    # artists: the candidate must credit everyone the canon credits (a cut feat. is a different version)
    if canon.artists:
        have = list(c.artists) + [c.title, c.extra.get("video_title") or ""]
        missing = [a for a in canon.artists if not any(artist_sim(a, h) >= 0.85 or _contains(h, a) for h in have)]
        if not missing:
            add("artists_all")
        elif artist_coverage(canon.artists[:1], have) < 1:
            # a re-upload under someone's account with the bare title (owner 2026-12-05: «на SC есть перезаливы»):
            # the artist is unknown, not different. Same title and length → just into the review band; only the
            # fingerprint against the Deezer preview can carry it to AUTO, a mismatch sinks it.
            reup = (c.extra.get("artist_from_uploader") and ts >= 0.95 and canon.duration_ms and dur
                    and abs(dur - canon.duration_ms) <= 2000)
            add("artist_missing", f"другой исполнитель: {', '.join(c.artists) or '—'}" + (" (перезалив?)" if reup else ""),
                0.4 if reup else 1.0)
        else:
            # the main artist is there, only a feat is not credited: SoundCloud uploads (the artist's own too) often
            # drop the feat from the title (2026-12-05: VILLIAN's own «ДИНАСТИЯ» without madk1d scored 0.33). Same
            # title, same length → a soft minus, short of AUTO: the fingerprint against the Deezer preview decides.
            same = ts >= 0.95 and canon.duration_ms and dur and abs(dur - canon.duration_ms) <= 2000
            k = (0.25 if c.official else 0.5) if same else 1.0
            add("artist_missing", f"не хватает исполнителей: {', '.join(missing)}", k)

    # version markers absent from the request (clean, sped up, nightcore, remix, live ...)
    text = " ".join([c.title, c.extra.get("video_title") or "", c.album or ""])
    unexpected = version_markers(text) - version_markers(canon.title) - version_markers(query)
    if unexpected & _REMIX and any(_contains(t, a) for a in canon.artists[1:] for t in (c.title, c.extra.get("video_title") or "")):
        # the store credits the remixer as an artist and leaves «Remix» out of the title (Deezer: «USB» by 17 SEVENTEEN,
        # treepside, pinq): «USB (treepside remix)» is the asked recording, the fingerprint still decides
        unexpected -= _REMIX
    if unexpected & _COVER and artist_coverage(canon.artists[:1], c.artists) == 1:
        unexpected -= _COVER  # a cover BY the asked artist is the recording asked for («drowsyy - Люби меня, Алина»)
    if unexpected and unexpected <= _CLEAN:
        add("clean_marker", "версия с цензурой: " + ", ".join(sorted(unexpected)))
    elif unexpected:
        add("version_marker", "маркер версии: " + ", ".join(sorted(unexpected)))

    edition = canon.extra.get("store_title")  # pipeline._original_release: the release renamed for Russia
    if edition and norm_title(c.title) == norm_title(edition):
        add("clean_marker", f"переименованная версия с цензурой: «{c.title}» вместо «{canon.title}»")

    # explicit
    if canon.explicit and c.explicit is True:
        add("explicit_match")
    if canon.explicit and c.explicit is False:
        add("clean_when_explicit", "источник помечен как clean, а оригинал explicit")

    # source quality
    if c.source == "soundcloud" and c.official:
        add("official", None)
    if c.source == "youtube":
        if c.official:
            add("official", None)
        elif c.extra.get("video_title") and _looks_like_clip(c.extra["video_title"]):
            add("clip", "клип, а не альбомная версия")
    if c.lossless or (c.bitrate or 0) >= 256:
        add("quality_high")
    elif c.bitrate and c.bitrate < 160 and c.source not in ("youtube", "soundcloud"):
        add("quality_low", f"низкий битрейт {c.bitrate} кбит/с")
    if ev.fake_lossless:
        add("fake_lossless", "поддельный lossless: спектр обрезан ≤ 16 кГц")
    if ev.resung:
        add("censored_vs_ref", f"цензура: перепетая версия, другие слова в {ev.resung} местах")
    elif ev.censor_sensitive >= 1:  # a word gone exactly where the lyrics swear / name a drug: an edit
        add("censored_vs_ref", f"цензура: {ev.censor_holes} заглушённых слов(а) там, где в тексте мат / запретное")
    elif ev.censor_holes >= 2:
        add("censored_vs_ref", f"цензура: {ev.censor_holes} заглушённых слова по сравнению с оригиналом")
    elif ev.censor_holes == 1:
        add("censor_ref_one", "возможна цензура: одно слово звучит иначе, чем в оригинале")
    elif ev.censor_unsure:  # differs from another version on a sensitive line; which one is the edit is not known
        add("censor_ref_one", f"возможна цензура: {ev.censor_unsure} слов(а) звучат иначе, чем в другой версии")
    if ev.resung_original:
        s.reasons.append("оригинал: слова не те, что в магазинной правке")
    # a guess by loudness alone: worth nothing once the words were compared (2026-12-07: «99 Problems» — the original
    # was found and proved, and stopped at 0.72 by its own pauses)
    if ev.censor_gaps >= 2 and not ev.words_ok:
        add("censor_suspect", f"подозрение на цензуру: {ev.censor_gaps} провала громкости в вокале")

    s.same = max(0.0, min(cap, s.value - sum(s.signals.get(k, 0) for k in CENSORED | LOW_QUALITY)))
    s.value = max(0.0, min(cap, s.value))
    # after the cap: else an untouched copy and a fast one both stop at 1.0 and the first downloaded wins
    if "speed_fixed" in s.signals or "speed_tempo" in s.signals:
        s.value = max(0.0, s.value - SPEED_FIXED_LESS)
    return s


_COVER = {"cover", "кавер"}
_REMIX = {"remix", "ремикс"}


def _contains(hay: str, needle: str) -> bool:
    from ..metadata.normalize import norm

    n = norm(needle)
    return bool(n) and f" {n} " in f" {norm(hay)} "


def _looks_like_clip(t: str) -> bool:
    from .sources.youtube import _CLIP

    return bool(_CLIP.search(t))
