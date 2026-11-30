"""Fractional indexing for playlist order: a key strictly between any two keys always exists,
so concurrent reorders on different devices merge without renumbering.
Ties (two devices picking the same key) are broken by item id at read time."""

from __future__ import annotations

DIGITS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"
_IDX = {c: i for i, c in enumerate(DIGITS)}


def _midpoint(a: str, b: str | None) -> str:
    if b is not None:
        n = 0
        while n < len(b) and (a[n] if n < len(a) else "0") == b[n]:
            n += 1
        if n > 0:
            return b[:n] + _midpoint(a[n:], b[n:])
    da = _IDX[a[0]] if a else 0
    db = _IDX[b[0]] if b is not None else len(DIGITS)
    if db - da > 1:
        return DIGITS[(da + db) // 2]
    if b is not None and len(b) > 1:
        return b[:1]
    return DIGITS[da] + _midpoint(a[1:], None)


def key_between(a: str | None, b: str | None) -> str:
    """Key k with a < k < b (None = open end)."""
    a = a or ""
    if b is not None and a >= b:
        raise ValueError(f"key_between: {a!r} >= {b!r}")
    if a and a.endswith("0") or (b and b.endswith("0")):
        raise ValueError("keys must not end with '0'")
    return _midpoint(a, b)


def keys_after(a: str | None, n: int) -> list[str]:
    out, cur = [], a
    for _ in range(n):
        cur = key_between(cur, None)
        out.append(cur)
    return out


def safe_between(a: str | None, b: str | None) -> str:
    """Like key_between, but tolerates a == b (two devices minted the same key): goes just after a."""
    if a is not None and b is not None and a >= b:
        return key_between(a, a + "z")
    return key_between(a, b)
