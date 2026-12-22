"""«Не та версия» (owner 2026-12-07): the user says what is wrong with a track's file, Hearth looks for another one,
the user says whether it is right now. Refused versions are never taken for this song again, the confirmed one is taken
first — also when the song left the «Поток» cache and comes back. The search itself is the usual pipeline (an ingest
item of origin «complaint») with rules that follow from the complaint. With «режим бета-тестера» on, everything tried is
written down for the report."""

from __future__ import annotations

import copy
import os
import platform
import re
import shutil
from collections import Counter
from dataclasses import fields
from pathlib import Path
from typing import TYPE_CHECKING

from sqlalchemy import select
from sqlalchemy.orm import Session

from .context import App
from .db.ids import uuid7
from .db.models import Complaint, File, IngestItem, Track
from .db.ops import now_ms
from .ingest.canon import Canon
from .ingest.sources.base import AudioCandidate
from .library.probe import decoded_seconds
from .metadata.normalize import norm, norm_title, title_sim

if TYPE_CHECKING:
    from .ingest.pipeline import Ingest

KINDS = {"censor": ("silence", "stutter", "words"), "short": (), "speed": (), "wrong": (), "other": ()}
OPEN = ("searching", "found", "review")
KEEP_MS = 3 * 24 * 3600_000  # an unanswered complaint holds its track in the cache this long
ROUNDS = 4
SAME_WORDS = "та же цензура: звучит как отвергнутая"
MORE_S = 3.0  # «обрезан»: the other version must be longer by this
NEAR_S = 0.5  # the file this close to the store's length: the store's length itself is the short one
WEB = ("youtube", "soundcloud", "hitparad")  # their ids and links are public; a friend's or a Soulseek user's are not


def key(c: AudioCandidate | dict) -> str:
    from .ingest.pipeline import cand_key

    return cand_key(c)


def candidate(d: dict) -> AudioCandidate:
    return AudioCandidate(**{f.name: d[f.name] for f in fields(AudioCandidate) if f.name in d})


def _plain(c: dict) -> dict:
    return candidate(c).to_json()


# ---------------------------------------------------------------- what is remembered about a song

def _same_song(s: Session, user_id: str, canon: Canon) -> list[Complaint]:
    me = (norm(canon.title), norm(canon.artists[0]) if canon.artists else "")
    return [c for c in s.scalars(select(Complaint).where(Complaint.user_id == user_id, Complaint.status != "closed")
                                 .order_by(Complaint.created_at, Complaint.id))
            if (c.deezer_id and c.deezer_id == str(canon.deezer_id or ""))
            or (norm(c.title), norm(c.artists_json[0]) if c.artists_json else "") == me]


def memory(app: App, canon: Canon) -> tuple[list[str], dict | None]:
    """(refused versions, the confirmed one) of this song: a later word of the user replaces an earlier one."""
    bad: set[str] = set()
    good = None
    with app.db.session() as s:
        for c in _same_song(s, app.user_id, canon):
            bad |= set(c.exclude_json or [])
            if c.status == "good" and c.good_json:
                good = c.good_json
                bad.discard(key(good))
            if good is not None and key(good) in bad:
                good = None
    return sorted(bad), good


def apply_memory(app: App, canon: Canon, origin: str) -> None:
    if origin == "complaint" or canon.extra.get("direct"):
        return
    from .ingest import offers

    bad, good = memory(app, canon)
    with app.db.session() as s:
        no = offers.refused(s, canon)  # «Отклонить» in «Проверить»
    if good and key(good) in no:
        good = None
    if bad := sorted({*bad, *no}):
        canon.extra["exclude"] = sorted({*(canon.extra.get("exclude") or []), *bad})
    if good and origin not in ("verify", "replace"):  # those look for something else on purpose
        canon.extra["prefer"] = good
        canon.extra.pop("shared", None)
    elif canon.extra.get("shared") and key(canon.extra.get("prefer") or {}) in (canon.extra.get("exclude") or []):
        canon.extra.pop("prefer", None)  # the friend's version is one the user has refused («Не та версия», «Не тот трек»)


def confirmed(s: Session, track_id: str) -> bool:
    last = s.scalar(select(Complaint).where(Complaint.track_id == track_id, Complaint.status != "closed")
                    .order_by(Complaint.created_at.desc()).limit(1))
    return last is not None and last.status in ("good", *OPEN)


def holds(s: Session, track_id: str) -> bool:
    """The track must not leave the cache: its complaint is not settled."""
    return s.scalar(select(Complaint.id).where(Complaint.track_id == track_id, Complaint.status.in_(OPEN),
                                               Complaint.updated_at > now_ms() - KEEP_MS).limit(1)) is not None


# ---------------------------------------------------------------- the user's side

def _installed(s: Session, track_id: str) -> IngestItem | None:
    """The search that brought the track's present file."""
    return s.scalar(select(IngestItem).where(IngestItem.track_id == track_id, IngestItem.status == "done")
                    .order_by(IngestItem.updated_at.desc()).limit(1))


def create(app: App, track_id: str, kind: str, detail: str | None = None, note: str | None = None,
           at_ms: int | None = None) -> str:
    from .ingest.pipeline import canon_from_track

    if kind not in KINDS or (detail and detail not in KINDS[kind]):
        raise ValueError("kind")
    with app.db.session() as s:
        t = s.get(Track, track_id)
        it = _installed(s, track_id)
        cand = copy.deepcopy(it.candidate_json) if it and it.candidate_json and it.candidate_json.get("source") else None
        old = s.scalar(select(Complaint).where(Complaint.track_id == track_id, Complaint.status.in_((*OPEN, "not_found"))))
        excl = set(old.exclude_json or []) if old else set()
        if old is not None:  # said again: the new words, what was refused stays refused
            _drop_item(app, s, old)
            s.delete(old)
        canon = Canon.from_json(copy.deepcopy(it.canon_json)) if it and it.canon_json else None
        found = {"canon_ms": canon.duration_ms if canon else None, "file_ms": t.duration_ms,
                 "version": _public(cand) if cand else None, "score": it.score if it else None,
                 "reasons": _reasons(it.reasons_json) if it else [], "tried": _tried(app, (cand or {}).get("tried")),
                 "origin": it.origin if it else "import"}
    canon = canon or canon_from_track(app, track_id)
    for k in ("exclude", "prefer", "pick", "complaint", "listen_dz", "defer_check", "direct", "listen_recheck", "shared", "shared_key", "playlist",
              *(x for x in canon.extra if x.startswith("verify_"))):
        canon.extra.pop(k, None)
    if cand:
        excl.add(key(cand))
    cid, now = uuid7(), now_ms()
    with app.db.session() as s:
        s.add(Complaint(id=cid, user_id=app.user_id, track_id=track_id, deezer_id=str(canon.deezer_id) if canon.deezer_id else None,
                        title=canon.title, artists_json=list(canon.artists), kind=kind, detail=detail,
                        note=(note or "").strip()[:500] or None, at_ms=at_ms, status="searching", canon_json=canon.to_json(),
                        exclude_json=sorted(excl), versions_json=[_plain(cand)] if cand else [], current_json=_plain(cand) if cand else None,
                        log_json=[{"at": now, "what": "first", **found}] if app.cfg.beta_tester else None,
                        created_at=now, updated_at=now))
    search(app, cid)
    return cid


def search(app: App, cid: str, pick: dict | None = None) -> str:
    from .ingest.pipeline import new_item

    with app.db.session() as s:
        c = s.get(Complaint, cid)
        canon = Canon.from_json(copy.deepcopy(c.canon_json))
        track_id = c.track_id
        canon.extra["complaint"] = {"id": cid}
        if pick:
            canon.extra["pick"] = pick
    iid = new_item(app, canon.query_text, origin="complaint", canon=canon, replace_track_id=track_id)
    with app.db.session() as s:
        c = s.get(Complaint, cid)
        c.item_id, c.status, c.message, c.updated_at = iid, "searching", None, now_ms()
    return iid


def _drop_item(app: App, s: Session, c: Complaint) -> None:
    it = s.get(IngestItem, c.item_id) if c.item_id else None
    if it is None or it.status == "done":
        return
    if it.status in ("queued", "review"):  # a running one sees that its complaint is over (run)
        it.status, it.staged_path = "rejected", None
        shutil.rmtree(app.cfg.staging_dir / it.id, ignore_errors=True)


def answer(app: App, ing: Ingest, cid: str, ok: bool) -> str:
    """«Теперь нормально?» about the version in place (found) or the one offered (review). Returns the status."""
    with app.db.session() as s:
        c = s.get(Complaint, cid)
        status, item_id = c.status, c.item_id
    if status not in ("found", "review"):
        raise ValueError(status)
    if ok and status == "review":
        done = ing.accept(item_id)
        if done.status != "done":
            raise ValueError("файл пропал, поищи ещё раз")
        with app.db.session() as s:
            s.get(Complaint, cid).track_id = done.track_id
    with app.db.session() as s:
        c = s.get(Complaint, cid)
        _log(c, "answer", ok=ok, version=_public(c.current_json) if c.current_json else None)
        c.updated_at = now_ms()
        if ok:
            c.status, c.good_json, c.message = "good", c.current_json, None
            return c.status
        _drop_item(app, s, c)
        if c.current_json:
            c.exclude_json = sorted({*c.exclude_json, key(c.current_json)})
    search(app, cid)
    return "searching"


def pick(app: App, cid: str, k: str) -> None:
    with app.db.session() as s:
        c = s.get(Complaint, cid)
        v = next((v for v in c.versions_json if key(v) == k), None)
        if v is None:
            raise ValueError("нет такой версии")
        v = copy.deepcopy(v)
        _drop_item(app, s, c)
        c.exclude_json = [x for x in c.exclude_json if x != k]
        _log(c, "picked", version=_public(v))
    search(app, cid, pick=v)


def close(app: App, cid: str) -> None:
    """«Оставить как есть»: nothing is remembered against the versions."""
    with app.db.session() as s:
        c = s.get(Complaint, cid)
        _drop_item(app, s, c)
        _log(c, "closed")
        c.status, c.updated_at = "closed", now_ms()


# ---------------------------------------------------------------- the search (called by Ingest._run_item)

def _rules(c: Complaint, canon: Canon, old: Path | None, old_ms: int) -> tuple[Canon, dict]:
    """The canon to search with, and what another version must be."""
    q = Canon.from_json(copy.deepcopy(canon.to_json()))
    q.extra["exclude"] = list(c.exclude_json)
    rule: dict = {}
    if c.kind == "censor":
        q.explicit = True
        # whatever the store says and its preview sounds like: the user heard an edit
        q.extra.update(sensitive=True, explicit_from="lyrics")
        if c.detail == "words":
            q.extra["edited"] = q.extra.get("edited") or ["жалоба"]
        if q.extra.get("sensitive_win") and c.at_ms:  # the button is pressed after the word was heard
            at = c.at_ms / 1000
            q.extra["sensitive_win"] = [*q.extra["sensitive_win"], [max(0.0, at - 15), at]]
        if old is not None:  # compared with the rest: what it lost shows which versions are whole
            q.extra.update(verify_file=str(old), verify_track=c.track_id)
    elif c.kind == "short" and old_ms:
        if not q.duration_ms or old_ms >= q.duration_ms - NEAR_S * 1000:
            q.duration_ms = 0  # the store's own length is the short one
            rule["min_ms"] = old_ms + MORE_S * 1000
        else:
            # shorter than the store, even by a second or two: a version of the store's length is the answer
            # (owner 2026-12-10: 121.4 s against 123 s demanded ≥ 124.4 s and refused the right 123.4 s copy)
            rule["min_ms"] = q.duration_ms - min(MORE_S * 1000, (q.duration_ms - old_ms) / 2)
        rule["max_ms"] = old_ms * 3  # «1 час», whole albums
        q.extra.update(min_ms=rule["min_ms"], max_ms=rule["max_ms"])
    elif c.kind == "speed" and old_ms:
        if not q.duration_ms or abs(old_ms - q.duration_ms) <= MORE_S * 1000:
            q.duration_ms, q.extra["no_reference"] = 0, True  # the store's preview has that speed too
        rule["other_than_ms"] = old_ms
    return q, rule


def _refusal(c: Complaint, q: Canon, rule: dict, got: tuple, old: Path | None, old_hash: str | None) -> str | None:
    """Why a downloaded version cannot be the answer; None = it can."""
    from .ingest.speedcheck import Speed
    from .ingest.wordcheck import MIN_CORR, RESUNG_CORR, compare, in_windows
    from .library.probe import audio_hash, probe

    cand, _, path, _ = got
    if cand.source == "library" or key(cand) in c.exclude_json:
        return "та же версия"
    if old_hash and audio_hash(path) == old_hash:
        return "тот же самый файл"
    ms = probe(path).duration_ms
    sp = Speed.from_json(got[3].speed if got[3] is not None else None)
    if sp is not None:
        ms = int(ms / sp.rate)  # the length it plays for
    if ms < rule.get("min_ms", 0) or ms > rule.get("max_ms", ms):
        return f"не та длина: {ms / 1000:.0f} с"
    if (o := rule.get("other_than_ms")) and abs(ms - o) < 0.03 * o:
        return "та же скорость"
    if c.kind == "censor" and old is not None:
        wins = q.extra.get("sensitive_win") or None
        d = compare(old, path, min_corr=RESUNG_CORR if c.detail == "words" else MIN_CORR)
        same = d.corr >= (RESUNG_CORR if c.detail == "words" else MIN_CORR)
        if same and not any(in_windows(x.t_a, [tuple(w) for w in wins] if wins else None) for x in d.diffs):
            return SAME_WORDS
    return None


def _this_song(canon: Canon, c: AudioCandidate) -> bool:
    """For the list to pick from: the sources also return other songs of the artist."""
    t = norm_title(canon.title)
    return title_sim(canon.title, c.title) >= 0.6 or t in norm(f"{c.title} {c.extra.get('video_title') or ''}")


def failed(app: App, item_id: str, e: Exception) -> None:
    with app.db.session() as s:
        c = s.scalar(select(Complaint).where(Complaint.item_id == item_id, Complaint.status == "searching"))
        if c is not None:
            c.status, c.message, c.updated_at = "not_found", "поиск сломался, попробуй ещё раз", now_ms()
            _log(c, "crashed", error=_clean(app, repr(e)))


def _cut_download(s: Session, track_id: str | None, old: Path | None, header_ms: int) -> tuple[dict | None, int]:
    """(the version in place, ms of sound) when its file has less sound than the version itself: the download broke
    off, the link is good (2026-12-08, Скриптонит «Привычка»: «обрезан», and the full track was that very link)."""
    it = _installed(s, track_id) if track_id and old else None
    v = it.candidate_json if it and it.candidate_json and it.candidate_json.get("source") else None
    if v is None or v["source"] not in WEB:
        return None, header_ms
    try:
        heard = round(decoded_seconds(old) * 1000)
    except Exception:
        heard = 0
    return (_plain(v), heard) if max(v.get("duration_ms") or 0, header_ms) - heard > MORE_S * 1000 else (None, header_ms)


def run(ing: Ingest, item_id: str, canon: Canon, query: str, workdir: Path) -> IngestItem:
    from .ingest.pipeline import AUTO, NET_DOWN, REVIEW, _down, yt_blocked

    app, cid = ing.app, canon.extra["complaint"]["id"]
    with app.db.session() as s:
        c = s.get(Complaint, cid)
        if c is None or c.item_id != item_id or c.status != "searching":
            return ing._set(item_id, status="rejected")
        s.expunge(c)
        t = s.get(Track, c.track_id) if c.track_id else None
        f = s.get(File, t.file_hash) if t is not None and not t.deleted and t.file_hash else None
        old_hash, old_ms = (f.sha256_audio, f.duration_ms) if f else (None, 0)
        old = app.cfg.lib_root / f.path_rel if f else None
        old = old if old is not None and old.exists() else None
        again, old_ms = _cut_download(s, c.track_id, old, old_ms) if c.kind == "short" else (None, old_ms)
    by_hand = canon.extra.get("pick")
    if again and not by_hand:
        c.exclude_json = [k for k in c.exclude_json if k != key(again)]
    q, rule = _rules(c, canon, old, old_ms)
    if again:
        rule["max_ms"] = q.extra["max_ms"] = max(rule.get("max_ms", 0), (again.get("duration_ms") or 0) + MORE_S * 1000)
        if not by_hand:
            q.extra["prefer"] = again
    tried: list[dict] = []
    versions: dict[str, dict] = {key(v): v for v in c.versions_json}
    refused: list[str] = []
    best = None
    for _ in range(1 if by_hand else ROUNDS):
        out = ing.find(q, workdir, query=query)
        tried += out.tried
        for cand, sc in [x for x in ing._cands if _this_song(q, x[0])][:15]:
            versions.setdefault(key(cand), {**cand.to_json(), "score": round(sc.value, 2), "why": sc.reasons[:3]})
        have = dict(ing._have)
        if out.staged is not None and out.best is not None:
            have.setdefault(key(out.best), (out.best, out.score, out.staged, out.evidence))
        new = []
        for got in sorted(have.values(), key=lambda x: -x[1].value):
            why = None if by_hand else _refusal(c, q, rule, got, old, old_hash)
            if why is None:
                best = got if got[1].value >= REVIEW and got[2] is not None else None
                break
            if key(got[0]) not in q.extra["exclude"] and got[0].source != "library":
                new.append(key(got[0]))
            tried.append({"candidate": got[0].to_json(), "refused": why})
        if best is not None or not new:
            break
        refused += new
        q.extra.pop("prefer", None)
        q.extra["exclude"] = sorted({*q.extra["exclude"], *new})
        shutil.rmtree(workdir, ignore_errors=True)
    silent = sorted({*(k for k, n in ing._net_fails.items() if n), *(["youtube"] if yt_blocked() else [])})
    down = _down(tried) or ([NET_DOWN] if silent and not tried else [])  # «did not answer» is not «found nothing»
    with app.db.session() as s:  # the user may have closed it, or said something else meanwhile
        now = s.get(Complaint, cid)
        over = now is None or now.item_id != item_id or now.status != "searching"
    if over:
        shutil.rmtree(workdir, ignore_errors=True)
        return ing._set(item_id, status="rejected")
    status, message, done = "not_found", None, None
    if best is None:
        shutil.rmtree(workdir, ignore_errors=True)
        alike = len({key(t["candidate"]) for t in tried if t.get("refused") == SAME_WORDS and t["candidate"].get("source") != "library"})
        if alike:  # not «nothing found»: either all are edited the same way, or none is
            message = f"сравнил с другими версиями ({alike}): в них слова звучат так же, как в твоём файле"
            message += ". Часть источников не ответила, можно попробовать позже" if down or silent else ""
        else:
            message = down[0] if down else ("другие версии нашлись, но с той же проблемой" if refused else "других версий не нашлось")
        it = ing._set(item_id, status="not_found", staged_path=None, reasons_json=[message], candidate_json={"tried": tried})
    else:
        cand, sc, path, ev = best
        it = ing._set(item_id, score=sc.value, reasons_json=sc.reasons, staged_path=str(path),
                      candidate_json={**cand.to_json(), "tried": tried, "fingerprint": ev.fingerprint_sim if ev else None,
                                      **({"speed": ev.speed} if ev and ev.speed else {})})
        if sc.value >= AUTO:
            it = done = ing.accept(item_id)
            if done.status != "done":
                raise RuntimeError(done.error)
            status = "found"
        else:
            it = ing._set(item_id, status="review")
            status, message = "review", "; ".join(sc.reasons[:2]) or None
    with app.db.session() as s:
        c = s.get(Complaint, cid)
        c.status, c.message, c.updated_at = status, message, now_ms()
        c.exclude_json = sorted({*c.exclude_json, *refused} - ({key(again)} - set(refused) if again else set()))
        c.versions_json = list(versions.values())[:30]
        if best is not None:
            c.current_json = best[0].to_json()
        if done is not None:
            c.track_id = done.track_id
        _log(c, "search", result=status, no_answer=silent, offered=dict(Counter(v["source"] for v in versions.values())), by_hand=bool(by_hand), version=_public(best[0].to_json()) if best else None,
             score=best[1].value if best else None, reasons=_reasons(best[1].reasons if best else [message]), tried=_tried(app, tried))
    return it


# ---------------------------------------------------------------- what the app shows

def listing(app: App) -> list[dict]:
    from .api.library import query_tracks
    from .ingest.pipeline import STAGE

    with app.db.session() as s:
        rows = list(s.scalars(select(Complaint).where(Complaint.user_id == app.user_id, Complaint.status.in_((*OPEN, "not_found")))
                              .order_by(Complaint.created_at.desc())))
        ids = [c.track_id for c in rows if c.track_id]
        tracks = {t["id"]: t for t in query_tracks(s, app.user_id, (Track.id.in_(ids),), include_preview=True)} if ids else {}
        out = []
        for c in rows:
            st = STAGE.get(c.item_id or "")
            out.append({"id": c.id, "track_id": c.track_id, "item_id": c.item_id, "title": c.title, "artists": c.artists_json,
                        "kind": c.kind, "detail": c.detail, "at_ms": c.at_ms, "status": c.status, "message": c.message,
                        "stage": st[1] if st else None, "track": tracks.get(c.track_id), "updated_at": c.updated_at,
                        "found": _shown(c.current_json) if c.current_json and c.status in ("found", "review") else None,
                        "versions": [{**_shown(v), "refused": key(v) in c.exclude_json} for v in c.versions_json]})
        return out


def _shown(v: dict) -> dict:
    x = v.get("extra") or {}
    return {"key": key(v), "source": v.get("source"), "title": x.get("video_title") or v.get("title"),
            "by": x.get("uploader") or ", ".join(v.get("artists") or []), "duration_ms": v.get("duration_ms") or 0,
            "bitrate": v.get("bitrate"), "why": v.get("why") or [],
            "url": _link(v) if v.get("source") in ("youtube", "soundcloud") else None}


# ---------------------------------------------------------------- the report of a beta tester

def _log(c: Complaint, what: str, **data) -> None:
    if c.log_json is not None:
        c.log_json = [*c.log_json, {"at": now_ms(), "what": what, **data}]


def _clean(app: App, text: str) -> str:
    """No folders (they carry the user's name) and no signed links."""
    for p in (str(app.cfg.data_dir), str(app.cfg.lib_root), str(Path.home())):
        for v in (p, p.replace("\\", "\\\\"), p.replace("\\", "/")):
            text = text.replace(v, "…")
    return re.sub(r"(https?://[^\s'\"?]+)\?[^\s'\"]*", r"\1", text)[:300]


def _link(v: dict) -> str | None:
    """A link without parameters (they may be signed)."""
    if v.get("source") == "youtube":
        return f"https://youtu.be/{v.get('id')}"
    return (v.get("url") or (v.get("extra") or {}).get("url") or "").split("?")[0] or None


def _reasons(rs: list | None) -> list[str]:
    return [r for r in rs or [] if r and "у друга" not in r]  # friends' names


def _public(v: dict) -> dict:
    x = v.get("extra") or {}
    web = v.get("source") in WEB
    d = {"source": v.get("source"), "title": v.get("title"), "artists": v.get("artists"), "duration_ms": v.get("duration_ms"),
         "bitrate": v.get("bitrate"), "official": v.get("official")}
    if web:
        d |= {"id": v.get("id"), "url": _link(v),
              "uploader": x.get("uploader"), "video_title": x.get("video_title"), "store_copy": x.get("store_copy")}
    return {k: w for k, w in d.items() if w is not None}


def _tried(app: App, tried: list[dict] | None) -> list[dict]:
    out = []
    for t in tried or []:
        d = {"version": _public(t.get("candidate") or {})}
        for k in ("score", "fingerprint", "lost_words", "unsure_words", "resung", "refused"):
            if t.get(k) not in (None, []):
                d[k] = t[k]
        friend = (t.get("candidate") or {}).get("source") not in (*WEB, "library")
        if t.get("reasons"):
            d["reasons"] = _reasons(t["reasons"])
        if t.get("error"):
            d["error"] = _clean(app, t["error"]) if not friend else "не скачалось"
        out.append(d)
    return out


def _failures(app: App, s: Session, since: int) -> list[dict]:
    """Tracks that were asked for and did not come, with what every source answered (2026-12-20: a friend could not
    add a track from an album, and nothing in the report said why)."""
    from .ingest.pipeline import WEB_NAMES

    its = s.scalars(select(IngestItem).where(IngestItem.user_id == app.user_id, IngestItem.updated_at > since,
                                             IngestItem.origin.in_(("search", "spotify", "csv", "listen")),
                                             IngestItem.status.in_(("not_found", "failed", "review")))
                    .order_by(IngestItem.updated_at.desc()).limit(200))
    out = []
    for it in its:
        c, v = it.canon_json or {}, it.candidate_json or {}
        sources = {k: {x: _clean(app, y) if isinstance(y, str) else y for x, y in a.items()}
                   for k, a in (v.get("sources") or {}).items() if k in WEB_NAMES}
        out.append({"at": it.updated_at, "title": c.get("title") or _clean(app, it.query), "artists": c.get("artists"),
                    "album": c.get("album"), "deezer_id": c.get("deezer_id"), "from": (c.get("extra") or {}).get("place") or it.origin,
                    "status": it.status, "score": it.score, "reasons": [_clean(app, r) for r in _reasons(it.reasons_json)],
                    "error": _clean(app, it.error) if it.error else None, "sources": sources, "tried": _tried(app, v.get("tried"))})
    return out


def report(app: App) -> dict:
    from .api.update import _git

    try:
        rev = _git("rev-parse", "--short", "HEAD").strip()
    except Exception:
        rev = None
    with app.db.session() as s:
        rows = list(s.scalars(select(Complaint).where(Complaint.user_id == app.user_id, Complaint.log_json.is_not(None))
                              .order_by(Complaint.created_at)))
        rows = [c for c in rows if c.log_json is not None]  # a JSON null is not an SQL one
        # only what happened since the last saved report (owner 2026-12-11: a friend sent the same file twice)
        since = app.cfg.report_saved_at
        rows = [c for c in rows if max([c.created_at or 0, *((e.get("at") or 0) for e in c.log_json)]) > since]
        return {"hearth": rev, "version": os.environ.get("HEARTH_APP_VERSION"),
                "sources_on": {"youtube": app.cfg.youtube_enabled, "soundcloud": app.cfg.soundcloud_enabled, "hitparad": app.cfg.mirrors_enabled},
                "not_added": _failures(app, s, since) if app.cfg.beta_tester else [],
                "system": platform.system(), "made_at": now_ms(), "complaints": [
            {"created_at": c.created_at, "title": c.title, "artists": c.artists_json, "deezer_id": c.deezer_id, "kind": c.kind,
             "detail": c.detail, "note": c.note, "at_ms": c.at_ms, "status": c.status,
             "good": _public(c.good_json) if c.good_json else None, "log": c.log_json} for c in rows]}
