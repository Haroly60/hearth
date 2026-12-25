"""Words hidden behind asterisks in the lyrics («на**й»), taken from Genius (owner 2026-12-25). Only such a word is replaced, and only
where the words around it are the same in both texts and it fits the letters that are left; the timing is not touched. A star
that marks something else («*Execute*») never fits, so it stays."""

from __future__ import annotations

import re

_WORD = re.compile(r"[\w*]+")
_TIME = re.compile(r"\[\d+:[\d.:]+\]|<\d+:[\d.:]+>")
AROUND = 4  # words on each side that are compared


def _norm(w: str) -> str:
    return w.lower().replace("ё", "е")


def _hidden(w: str) -> re.Pattern | None:
    """What may stand there; None: not a word with letters hidden."""
    if "*" not in w or w[0] == "*" and w.strip("*"):
        return None
    return re.compile("".join(r"[^\W\d_]{1,8}" if p[0] == "*" else re.escape(_norm(p)) for p in re.findall(r"\*+|[^*]+", w)))


def starred(text: str | None) -> bool:
    return any(_hidden(m.group()) and m.group().strip("*") for m in _WORD.finditer(_TIME.sub(" ", text or "")))


def uncover(text: str, full: str) -> str:
    """`text` with the words `full` (the same song, not censored) has in those places."""
    words = list(_WORD.finditer(_TIME.sub(lambda m: " " * len(m.group()), text)))
    clean = re.sub(r"(?m)^\[[^\]\n]*\]$", " ", full)  # «[Припев]»
    other = [m.group() for m in _WORD.finditer(clean)]
    keys = [_norm(w) for w in other]
    out, end = [], 0
    for i, m in enumerate(words):
        rx = _hidden(m.group())
        if rx is None:
            continue
        around = [(k, _norm(words[i + k].group())) for k in range(-AROUND, AROUND + 1) if k and 0 <= i + k < len(words) and "*" not in words[i + k].group()]
        best: dict[str, int] = {}
        for j, w in enumerate(keys):
            if not rx.fullmatch(w):
                continue
            # an unbroken run of the same words next to it, not a chance word further away
            same = sum(1 for side in (-1, 1) for _ in _run(around, keys, j, side))
            best[other[j]] = max(best.get(other[j], 0), same)
        top = max(best.values(), default=0)
        fits = {_norm(w) for w, n in best.items() if n == top}
        if top < (2 if m.group().strip("*") else AROUND) or len(fits) != 1:
            continue
        w = next(w for w, n in best.items() if n == top)
        a = m.group()[0]
        w = w if a == "*" else (w[0].upper() if a.isupper() else w[0].lower()) + w[1:]
        out += [text[end:m.start()], w]
        end = m.end()
    return "".join([*out, text[end:]])


def _run(around: list[tuple[int, str]], keys: list[str], j: int, side: int):
    for k, w in sorted((x for x in around if x[0] * side > 0), key=lambda x: abs(x[0])):
        if not (0 <= j + k < len(keys) and keys[j + k] == w):
            return
        yield k
