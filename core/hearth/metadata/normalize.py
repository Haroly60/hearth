"""Text normalisation and fuzzy comparison for matching."""

from __future__ import annotations

import re
import unicodedata
from functools import lru_cache

from rapidfuzz import fuzz

_PAREN = re.compile(r"[\(\[][^\)\]]*[\)\]]")
_NONWORD = re.compile(r"[^\w]+", re.UNICODE)
# cyrillic look-alikes that people mix in latin names and vice versa
_TRANSLIT = str.maketrans({"ё": "е", "й": "и"})

VERSION_MARKERS = [
    "clean", "edited", "radio edit", "censored", "sped up", "speed up", "slowed", "nightcore", "8d",
    "reverb", "karaoke", "instrumental", "cover", "live", "remix", "extended", "acapella", "a cappella",
    "tiktok version", "super slowed", "ultra slowed",
    # 2026-12-05: «Metal Version by …» came into «Поток» as if it were the song
    "metal version", "rock version", "piano version", "acoustic version", "orchestral version", "lofi version",
    "acoustic", "lofi", "lo fi", "bass boosted", "mashup", "jersey club", "hardstyle",
    # 2026-12-07: hitparad «Big Tymers (BassBoosted)», «Ladidadida [Low Bass by NS]» came in as the album's tracks
    "bassboosted", "bass boost", "bassboost", "low bass", "рингтон", "ringtone",
    "ремикс", "кавер", "акустика", "акустическая версия", "spedup",
    # 2026-12-05: hitparad.fm «Код гиас (Минус)» = the instrumental, scored 0.72 (its «lost words» were all of them)
    "минус", "минусовка", "инструментал", "караоке", "без слов", "минус с бэками", "minus",
]


def norm(s: str) -> str:
    s = unicodedata.normalize("NFKD", s)
    s = "".join(c for c in s if not unicodedata.combining(c))
    s = s.lower().translate(_TRANSLIT)
    return _NONWORD.sub(" ", s).strip()


def norm_title(s: str) -> str:
    return norm(_PAREN.sub(" ", s)) or norm(s)


def title_sim(a: str, b: str) -> float:
    na, nb = norm_title(a), norm_title(b)
    if not na or not nb:
        return 0.0
    return max(fuzz.ratio(na, nb), fuzz.token_sort_ratio(na, nb), fuzz.ratio(norm(a), norm(b))) / 100


_LAT, _CYR = "aceopxykmtbh", "асеорхукмтвн"
_TO_CYR, _TO_LAT = str.maketrans(_LAT, _CYR), str.maketrans(_CYR, _LAT)


def mixed_script(s: str) -> bool:
    """Latin and Cyrillic letters in one word: an account that only looks like the artist's."""
    return any(re.search("[a-z]", w) and re.search("[а-я]", w) for w in norm(s).split())


def _one_script(s: str) -> str:
    """«Cкриптoнит» with a Latin C and o (SoundCloud, 2026-12-08) reads as the Cyrillic name it stands for."""
    def fix(w: str) -> str:
        lat, cyr = len(re.findall("[a-z]", w)), len(re.findall("[а-я]", w))
        return w if not lat or not cyr else w.translate(_TO_CYR if cyr >= lat else _TO_LAT)

    return " ".join(fix(w) for w in s.split())


def artist_sim(a: str, b: str) -> float:
    na, nb = _one_script(norm(a)), _one_script(norm(b))
    if not na or not nb:
        return 0.0
    return max(fuzz.ratio(na, nb), fuzz.ratio(na.replace(" ", ""), nb.replace(" ", ""))) / 100


def artist_coverage(wanted: list[str], have: list[str], thr: float = 0.85) -> float:
    """Share of `wanted` artists that appear in `have` (fuzzy)."""
    if not wanted:
        return 1.0
    hit = sum(1 for w in wanted if any(artist_sim(w, h) >= thr for h in have))
    return hit / len(wanted)


_MARKERS = [(m, f" {norm(m)} ") for m in VERSION_MARKERS]


@lru_cache(maxsize=8192)  # the wave asks for every title of the library at each portion (2026-12-24: 62 % of its time)
def _markers_in(text: str) -> frozenset[str]:
    t = " " + norm(text) + " "
    return frozenset(m for m, n in _MARKERS if n in t)


def version_markers(text: str) -> set[str]:
    return set(_markers_in(text))
