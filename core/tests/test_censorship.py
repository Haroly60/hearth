"""Originals only (2026-12-05): swearing lyrics make a canon explicit, muted words are caught against the
explicit preview, «Поток» lists drop remixes / covers / store edits."""

import subprocess

import pytest

from hearth.ingest.audiocheck import censored_vs
from hearth.ingest.canon import Canon
from hearth.ingest.pipeline import swears
from hearth.ingest.scoring import AUTO, AudioEvidence, score
from hearth.ingest.sources.base import AudioCandidate
from hearth.metadata.normalize import version_markers
from hearth.recs.engine import _is_original, song_key, version_penalty


@pytest.mark.parametrize("text", ["Сука, хватит со мной играть", "Пошёл нахуй", "А я уже заёбанный по самое горло",
                                  "ахуєнний тіп", "Fuck 'em though", "this bitch start crying", "Тихо, бля"])
def test_swearing_is_seen(text):
    assert swears(text)


@pytest.mark.parametrize("text", ["Употребление", "Сукно и небо", "Хлебать суп", "Мудрый худой хулиган",
                                  "Charles Dickens", "Ты похож на кота", ""])
def test_ordinary_words_are_not_swearing(text):
    assert not swears(text)


def test_version_markers_and_deezer_originals():
    assert version_markers("DON’T PLAY BAE (Metal Version by MIRASCREAM)")
    assert version_markers("METAMORPHOSIS 3 (Sped Up)")
    assert not version_markers("ty pohozh na kota (remaster)")
    assert _is_original({"title": "Крит"}) and not _is_original({"title": "Крит", "explicit_content_lyrics": 3})
    # versions may play in «Поток» (owner 2026-12-05); censored edits may not
    assert _is_original({"title": "Song", "title_version": "(Acoustic Version)"})
    assert not _is_original({"title": "Song (Clean)"})
    assert song_key("Зая (Sped Up)", "sqwore") == song_key("Зая", "sqwore") == song_key("Зая - Remix", "sqwore")
    assert version_penalty("Зая (Sped Up)") > version_penalty("Зая (Remix)") > version_penalty("Зая") == 0


def _song(path, secs, mute_at=()):
    """A «voice» (band-passed noise with an irregular syllable envelope) over a «beat» (60 Hz); muting a word
    leaves the beat. Same seed = the same recording, so a shorter render is its preview."""
    en = "+".join(f"between(t,{t},{t + 0.4})" for t in mute_at) or "0"
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", f"anoisesrc=d={secs}:c=pink:seed=7", "-f", "lavfi",
                    "-i", f"sine=f=60:d={secs}", "-filter_complex",
                    "[0]highpass=f=300,lowpass=f=3400,volume='0.5+0.3*sin(2*PI*t*1.3)+0.2*sin(2*PI*t*0.37)':eval=frame,"
                    f"volume=enable='{en}':volume=0.01[v];[1]volume=0.2[b];[v][b]amix=inputs=2:normalize=0",
                    str(path)], check=True)
    return path


def test_muted_words_are_found_against_the_reference(tmp_path):
    ref = _song(tmp_path / "ref.wav", 30)
    assert censored_vs(ref, _song(tmp_path / "same.wav", 40))[0] == 0
    n, corr = censored_vs(ref, _song(tmp_path / "cut.wav", 40, mute_at=(8, 15, 22)))
    assert n >= 2 and corr > 0.5


def test_censored_candidate_is_not_auto():
    canon = Canon(title="Song", artists=["Art"], duration_ms=180_000, explicit=True)
    c = AudioCandidate(source="youtube", id="x", title="Song", artists=["Art"], duration_ms=180_000, official=True)
    assert score(canon, c, AudioEvidence(fingerprint_sim=0.9, duration_ms=180_000)).value >= AUTO
    assert score(canon, c, AudioEvidence(fingerprint_sim=0.9, duration_ms=180_000, censor_holes=3)).value < AUTO


def test_soundcloud_titles_and_own_uploads():
    from hearth.ingest.sources.soundcloud import SoundCloud

    canon = Canon(title="Зая", artists=["Sqwore"], duration_ms=83_000)
    own = SoundCloud._parse({"id": 1, "title": "зая", "uploader": "sqwore", "duration": 82.9}, canon)
    assert own.artists == ["sqwore"] and own.title == "зая" and own.official
    fan = SoundCloud._parse({"id": 2, "title": "Sqwore - Зая", "uploader": "nsssive", "duration": 85}, canon)
    assert fan.artists == ["Sqwore"] and fan.title == "Зая" and not fan.official
