import subprocess

from hearth.ingest.audiocheck import censor_gaps, is_fake_lossless
from hearth.ingest.canon import Canon, parse_query, read_exportify, text_score
from hearth.ingest.scoring import AUTO, REVIEW, AudioEvidence, score
from hearth.ingest.sources.base import AudioCandidate
from hearth.metadata.sources import Candidate

CANON = Canon(title="Кащенко", artists=["Boulevard Depo", "PowerpuffLuv"], duration_ms=180_000, explicit=True, isrc="RUA1X2000001")


def cand(**kw) -> AudioCandidate:
    base = dict(source="youtube", id="x", title="Кащенко", artists=["Boulevard Depo", "PowerpuffLuv"],
                duration_ms=180_500, official=True, bitrate=160)
    base.update(kw)
    return AudioCandidate(**base)


def test_official_original_is_auto():
    s = score(CANON, cand())
    assert s.value >= AUTO, s


def test_fingerprint_confirmation_dominates():
    assert score(CANON, cand(), AudioEvidence(fingerprint_sim=0.93)).value == 1.0
    s = score(CANON, cand(), AudioEvidence(fingerprint_sim=0.5))
    assert s.value < REVIEW and any("отпечаток" in r for r in s.reasons)


def test_clean_sped_up_and_cut_feat_are_never_auto():
    for c in (
        cand(title="Кащенко (Clean)"),
        cand(title="Кащенко (sped up)"),
        cand(extra={"video_title": "Boulevard Depo - Кащенко (Nightcore)"}),
        cand(artists=["Boulevard Depo"]),  # feat. missing
        cand(explicit=False),
    ):
        s = score(CANON, c)
        assert s.value < AUTO, (c, s)
    # ...and a remix stays out unless it was asked for
    assert score(CANON, cand(title="Кащенко (Remix)")).value < REVIEW
    assert score(Canon(title="Кащенко (Remix)", artists=["Boulevard Depo"], duration_ms=180_000), cand(title="Кащенко (Remix)", artists=["Boulevard Depo"])).value >= AUTO


def test_duration_rules():
    assert score(CANON, cand(duration_ms=184_000)).value < score(CANON, cand()).value
    assert score(CANON, cand(duration_ms=200_000)).value < REVIEW


def test_text_without_a_dash_names_the_artist():
    def c(title, *artists):
        return Candidate(source="deezer", source_id="1", title=title, artists=list(artists), duration_ms=1)

    def s(q, cand):
        return text_score(q, *parse_query(q), cand)

    tape = "Big Baby Tape"
    for q in ("big baby tape errday", "errday big baby tape", "Big Baby Tape - ERRDAY"):
        assert s(q, c("ERRDAY", tape)) >= 0.95
        assert s(q, c("Bandana", tape)) < 0.6
        assert s(q, c("ERRDAY", tape)) > s(q, c("Errday", "Wiz Khalifa"))
    assert s("white punk isaeva шипы / дюраг", c("Шипы / Дюраг", "White Punk", "ISAEVA")) >= 0.95
    assert s("yesterday beatles", c("Yesterday", "The Beatles")) > s("yesterday beatles", c("Yesterday Beatles", "Cover"))
    assert s("big baby tape", c("Big Tymers", tape)) < 0.6  # only the artist: no song asked for
    assert s("sqwore зая", c("завтра", "Sqwore")) < 0.6
    assert s("funeral last time", c("One Last Time", "Jamie She")) < 0.6
    assert s("one more time", c("One More Time", "Daft Punk")) >= 0.95


def test_parse_query_and_csv():
    assert parse_query("Boulevard Depo, PowerpuffLuv - Кащенко") == (["Boulevard Depo", "PowerpuffLuv"], "Кащенко")
    assert parse_query("Кащенко (feat. PowerpuffLuv)") == (["PowerpuffLuv"], "Кащенко")
    csv = ("Track URI,Track Name,Artist Name(s),Album Name,Album Release Date,Duration (ms),Explicit,ISRC\n"
           "spotify:track:1,Кащенко,\"Boulevard Depo,PowerpuffLuv\",Alb,2020-01-01,180000,true,RUA1X2000001\n"
           "spotify:track:2,Song,\"Tyler, The Creator\",Alb,2019,1000,false,\n")
    rows = read_exportify(csv)
    assert rows[0].artists == ["Boulevard Depo", "PowerpuffLuv"] and rows[0].explicit and rows[0].isrc == "RUA1X2000001"
    assert rows[1].artists == ["Tyler, The Creator"] and rows[1].explicit is False and rows[1].year == 2019


def _gen(path, af=None, codec=("-c:a", "flac")):
    args = ["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "anoisesrc=color=pink:amplitude=0.3:d=30:r=44100"]
    if af:
        args += ["-af", af]
    subprocess.run([*args, *codec, str(path)], check=True)


def test_fake_lossless_detector(tmp_path):
    real, fake, mp3 = tmp_path / "real.flac", tmp_path / "fake.flac", tmp_path / "x.mp3"
    _gen(real)
    # the usual fake: a lossy encode (16 kHz low-pass) decoded back into FLAC
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(real), "-c:a", "libmp3lame", "-b:a", "128k", "-cutoff", "16000", str(mp3)], check=True)
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(mp3), "-c:a", "flac", str(fake)], check=True)
    assert not is_fake_lossless(real)
    assert is_fake_lossless(fake)


def test_censor_gap_detector(tmp_path):
    clean, muted = tmp_path / "a.flac", tmp_path / "b.flac"
    _gen(clean)
    # three 0.5 s mutes in the middle, like bleeped words
    _gen(muted, af="volume=enable='between(t,10,10.5)+between(t,14,14.5)+between(t,20,20.4)':volume=0.001")
    assert censor_gaps(clean) == 0
    assert censor_gaps(muted) >= 2


# 2026-12-12: the USB remix (Deezer «USB» by 17 SEVENTEEN, treepside, pinq) was on SoundCloud twice as re-uploads
USB = Canon(title="USB", artists=["17 SEVENTEEN", "treepside", "pinq"], duration_ms=118_000)


def test_the_remixer_named_in_the_title_is_the_asked_remix():
    s = score(USB, cand(title="USB (treepside remix)", artists=["17 SEVENTEEN", "pinq"], duration_ms=118_000))
    assert not any("маркер версии" in r for r in s.reasons)
    s = score(USB, cand(title="USB (Moscow remix)", artists=["17 SEVENTEEN", "treepside", "pinq"], duration_ms=118_000))
    assert any("маркер версии" in r for r in s.reasons)  # someone else's remix still is another version


def test_reuploads_are_read_against_the_asked_song():
    from hearth.ingest.sources.soundcloud import SoundCloud

    def parse(raw):
        c = SoundCloud._parse({"id": 1, "title": raw, "uploader": "fan"}, USB)
        return c.title, c.artists

    assert parse("USB - 17 SEVENTEEN, treepside, PINQ") == ("USB", ["17 SEVENTEEN", "treepside", "PINQ"])
    assert parse("17 - Seventeen,treepside,pinq - Usb Remix")[0] == "Usb (Remix)"
    assert parse("17 SEVENTEEN - USB") == ("USB", ["17 SEVENTEEN"])  # the usual order stays
