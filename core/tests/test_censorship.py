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


# ---- 2026-12-05 (2): drug words, versions against each other, the old MP3 mirror, covers by the asked artist

def test_sensitive_lines_have_drug_words_and_times():
    from hearth.ingest.pipeline import sensitive_lines

    lrc = "[00:42.14]Десятка на пятак, я вырубаю оптом (только шишки)\n[00:46.60]ничего такого\n[00:55.60]Выдыхаю в потолок испарения сативы"
    hit, at = sensitive_lines(lrc)
    assert hit and at == [42.14, 55.6]
    assert sensitive_lines("", "просто песня про любовь и дождь") == (False, [])
    assert sensitive_lines("", "сука, это песня")[0]


def test_lost_words_says_which_version_lost_them(tmp_path):
    from hearth.ingest.audiocheck import lost_words

    full = _song(tmp_path / "full.wav", 40)
    cut = _song(tmp_path / "cut.wav", 40, mute_at=(8, 22))
    a_lost, b_lost, corr = lost_words(cut, full)
    assert corr > 0.8 and len(a_lost) >= 2 and not b_lost
    assert lost_words(full, _song(tmp_path / "same.wav", 40))[:2] == ([], [])


def test_word_lost_on_a_sensitive_line_is_not_auto():
    canon = Canon(title="Song", artists=["Art"], duration_ms=180_000, explicit=True)
    c = AudioCandidate(source="youtube", id="x", title="Song", artists=["Art"], duration_ms=180_000, official=True)
    ev = AudioEvidence(fingerprint_sim=0.9, duration_ms=180_000, censor_holes=1, censor_sensitive=1)
    assert score(canon, c, ev).value < AUTO


def test_cover_by_the_asked_artist_is_not_another_version():
    canon = Canon(title="Люби меня, Алина", artists=["drowsyy"], source="text")
    own = AudioCandidate(source="soundcloud", id="1", title="Люби Меня, Алина (кавер на cupsize типа)",
                         artists=["drowsyy"], duration_ms=101_000, official=True)
    other = AudioCandidate(source="soundcloud", id="2", title="люби меня, алина (cover)", artists=["opiathh"], duration_ms=93_000)
    assert score(canon, own).value >= 0.5 and "маркер" not in " ".join(score(canon, own).reasons)
    assert score(canon, other).value < 0.5


def test_hitparad_page_items_oldest_first():
    from hearth.ingest.sources.hitparad import parse_items

    page = ('x{\\"id\\":5552982,\\"artist\\":\\"Pharaoh feat Boulevard Depo\\",\\"title\\":\\"Козловский\\",\\"version\\":\\"\\",'
            '\\"duration\\":167,\\"bitrate\\":320,\\"size\\":6700930,\\"play\\":\\"https://dl3s4.hitparad.fm/aGk=\\"}'
            '{\\"id\\":2622000,\\"artist\\":\\"Pharaoh\\",\\"title\\":\\"Козловский\\",\\"version\\":\\"Remix\\",'
            '\\"duration\\":167,\\"bitrate\\":192,\\"size\\":1,\\"play\\":\\"https://dl3s4.hitparad.fm/aGk=\\"}')
    items = parse_items(page)
    assert [i.id for i in items] == ["2622000", "5552982"]
    assert items[0].title == "Козловский (Remix)" and items[1].artists == ["Pharaoh", "Boulevard Depo"]
    assert items[1].bitrate == 320 and items[1].duration_ms == 167_000


def test_renamed_release_is_found_by_its_original_title():
    """2026-12-05: Deezer has Агата Кристи «Опиум» as «Для никого»: «Опиум для никого» is the original, not
    a different song."""
    from hearth.ingest.canon import Canon
    from hearth.ingest.scoring import AUTO, restored_words, score
    from hearth.ingest.sources.base import AudioCandidate

    assert restored_words("Для никого", "Опиум для никого") == ["опиум"]
    assert restored_words("Для никого", "Любовь для никого") == []
    c = Canon(title="Для никого", artists=["Агата Кристи"], duration_ms=236000, source="deezer")
    orig = score(c, AudioCandidate(source="hitparad", id="1", title="Опиум для никого", artists=["Агата Кристи"], duration_ms=236000))
    edit = score(c, AudioCandidate(source="youtube", id="2", title="Для никого", artists=["Агата Кристи"], duration_ms=236000))
    assert orig.value >= AUTO and orig.value > edit.value


# ---- 2026-12-05 (13): words changed, not muted (madk1d «Барыга»: the store master muffles «барыга», −2.7 dB)

def _muffled(path, secs, at=()):
    """The same «recording» as _song, with words muffled (low-passed) instead of muted: the level barely drops."""
    base = _song(path.with_suffix(".base.wav"), secs)
    en = "+".join(f"between(t,{t},{t + 0.4})" for t in at) or "0"
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(base), "-af",
                    f"lowpass=f=700:poles=2:enable='{en}',volume=2.5:enable='{en}'", str(path)], check=True)
    return path


def test_changed_words_are_found_by_spectrum(tmp_path):
    from hearth.ingest.wordcheck import compare

    full = _song(tmp_path / "full.wav", 40)
    assert compare(full, _song(tmp_path / "same.wav", 40)).diffs == []
    c = compare(_muffled(tmp_path / "edit.wav", 40, at=(8, 22)), full)
    assert c.same_recording and [round(d.t_a) for d in c.diffs] == [8, 22]
    assert all(d.d_hi < -2 for d in c.diffs)  # the edit lost the consonants
    muted = compare(_song(tmp_path / "cut.wav", 40, mute_at=(15,)), full)
    assert [round(d.t_a) for d in muted.diffs] == [15]


def test_verdicts_vote_and_listen_to_the_level():
    from hearth.ingest.wordcheck import Compared, Diff, verdicts

    edit_vs = Compared(0.0, 0.95, [Diff(8.0, 8.0, 0.4, -0.2, 0.3)])  # reversed word: same level
    pairs = {(0, 1): edit_vs, (0, 2): edit_vs, (1, 2): Compared(0.0, 0.97, [])}
    v = verdicts(3, pairs, [(7.5, 11.0)])
    assert v[0].lost == [8.0] and not v[1].lost and not v[2].lost
    # two versions only: the level decides, else nobody is blamed yet (the pipeline fetches another one)
    v = verdicts(2, {(0, 1): Compared(0.0, 0.9, [Diff(8.0, 8.0, 0.4, -2.7, -5.4)])}, [(7.5, 11.0)])
    assert v[0].lost == [8.0] and not v[1].lost
    v = verdicts(2, {(0, 1): edit_vs}, [(7.5, 11.0)])
    assert v[0].unsure == [8.0] and v[1].unsure == [8.0] and not v[0].lost
    # outside the lines with a swear / drug word a difference is another mix, not censorship
    assert verdicts(2, {(0, 1): Compared(0.0, 0.9, [Diff(30.0, 30.0, 0.4, -9, -9)])}, [(7.5, 11.0)])[0].lost == []
    # another recording does not vote
    v = verdicts(3, {**pairs, (1, 2): Compared(0.0, 0.3, [])}, None)
    assert v[0].unsure == [8.0]


def test_sensitive_windows_end_at_the_next_line():
    from hearth.ingest.pipeline import sensitive_windows

    lrc = ("[00:08.15] Мой барыга сказал скоро сдохнет\n[00:12.14] Вся эта грязь ночных кварталов\n"
           "[00:34.94] В таблетках, я в таблетках\n[00:38.28] Найти меня анрил\n[00:44.95] Я побледнел от перков")
    hit, wins = sensitive_windows(lrc)
    assert hit and wins == [(8.15, 12.14), (34.94, 38.28), (44.95, 52.95)]


def test_another_mix_is_not_censorship():
    from hearth.ingest.wordcheck import Compared, Diff, verdicts

    wins = [(27.9, 31.0)]
    mix = Compared(0.0, 0.93, [Diff(t, t, 0.4, -6, -3) for t in (16.7, 29.0, 48.7, 51.8, 57.0, 78.8, 85.7, 98.5)])
    v = verdicts(3, {(0, 1): mix, (0, 2): Compared(0.0, 0.99, []), (1, 2): mix}, wins)
    assert all(not x.lost and not x.unsure for x in v)


def test_slang_lines_count_as_sensitive():
    """Owner 2026-12-05: Big Baby Tape «Surname» — the censored YouTube copy muted «drugs», «курим», «зенов», «дует»,
    «наркота», «жопу», «сосёт за xanny»; without those lines its holes looked like another mix."""
    from hearth.ingest.pipeline import sensitive_windows

    for line in ["Я миксую drugs", "Опустил ракету, да мы курим с Илон Маском", "В капе после зенов",
                 "Вся команда дует, но мы дуем не в оркестре", "наркота в моём реестре", "Она дала жопу",
                 "она сосёт за xanny", "Пуссибои видят Бэнзо"]:
        assert sensitive_windows(f"[00:10.00] {line}\n[00:13.00] ля-ля")[1] == [(10.0, 13.0)], line
    for line in ["сосед сосна насос", "курица и кураж", "дуэт на Зените", "новые shoes"]:
        assert sensitive_windows(f"[00:10.00] {line}")[1] == [], line


def test_prod_credit_is_not_searched_for():
    from hearth.ingest.canon import Canon

    assert Canon(title="Surname (Prod. DJ Tape & Aarne)", artists=["Big Baby Tape"]).search_title == "Surname"
    assert Canon(title="Prod", artists=["X"]).search_title == "Prod"


def test_edit_marks_in_the_store_text():
    """2026-12-06 ПАРАНОЙЯ «Шофёр»: the store's text carries a disclaimer and words cut to «п-»."""
    from hearth.ingest.pipeline import edit_marks

    lrc = ("[00:00.36] Мы не пропагандируем употребление -тиков\n[00:56.17] Кладу п- на язык, скилла нет — учи азы\n"
           "[00:49.55] На- bottle бренда Coca-Cola")
    assert edit_marks(lrc)
    assert not edit_marks("[00:10.00] Кто-то где-то что-то — да\n[00:12.00] Это riot muzik")


def test_upload_titles():
    from hearth.ingest.scoring import longer_title, upload_title
    from hearth.metadata.normalize import title_sim

    assert title_sim("Шофёр", upload_title("шофёр +eelijahh (fumiko!) [на всех площадках]")) == 1.0
    assert longer_title("KYLIE", "KYLIE MINOGUE")
    assert not longer_title("RIOT MUZIK", "RIOT MUZIK v1")
    assert not longer_title("KYLIE", "KYLIE (sped up)") and not longer_title("Love", "Love Is A Long Road Home")


def test_resung_edit_groups():
    """Copies of the store edit vs copies of the original: the group with the store's YouTube copy is the edit;
    without one, the later upload."""
    from hearth.ingest.wordcheck import Compared, Diff, edit_groups

    resung = Compared(0.0, 0.78, [Diff(t, t, 0.3, 1.0, -1.0) for t in (15.8, 23.5, 29.1, 44.3)])
    pairs = {(0, 1): Compared(0.0, 0.99, []), (0, 2): resung, (1, 2): resung}
    e, o, spots = edit_groups(3, pairs, store={2}, uploaded=[None, None, None])
    assert e == {2} and o == {0, 1} and spots[2] == 4
    day = 86400
    e, o, _ = edit_groups(3, pairs, store=set(), uploaded=[1_718_000_000, None, 1_718_000_000 + 300 * day])
    assert e == {2} and o == {0, 1}
    assert edit_groups(3, pairs, store=set(), uploaded=[None, None, None])[:2] == (set(), set())


def test_a_muted_copy_does_not_vote():
    """9mice «RIOT MUZIK»: two copies of the store edit (muted −7 dB on a «факаю» line) outvoted the artist's own
    upload on an unclear spot; a version proven muted no longer votes."""
    from hearth.ingest.wordcheck import Compared, Diff, verdicts

    wins = [(58.0, 61.0), (90.0, 92.0)]
    orig_vs_edit = Compared(0.0, 0.91, [Diff(58.9, 58.9, 1.1, 6.9, 6.5), Diff(91.0, 91.0, 0.22, 0.6, 1.3)])
    pairs = {(0, 1): orig_vs_edit, (0, 2): orig_vs_edit, (1, 2): Compared(0.0, 0.99, [])}
    v = verdicts(3, pairs, wins)
    assert not v[0].lost and 58.9 in v[1].lost and 58.9 in v[2].lost


def test_song_without_lrclib_text_is_checked_by_genius_text_or_title(app, monkeypatch):
    """Owner 2026-12-22, THRILL PILL «Не еби мозги»: LRCLIB has no text, the store's audio is muted — versions were
    never compared. Genius's text (or a title that swears) makes the song sensitive."""
    from hearth.ingest import pipeline as P
    from hearth.ingest.canon import Canon

    ing = P.Ingest(app, sources=[])
    monkeypatch.setattr(ing, "_lyrics", lambda canon: {})
    monkeypatch.setattr(ing, "_original_release", lambda canon: None)

    def done(title, genius=""):
        monkeypatch.setattr(ing, "_genius_text", lambda canon: genius)
        return ing.complete(Canon(title=title, artists=["A"], duration_ms=1000, explicit=True, deezer_id="1",
                                  preview="https://dz/p.mp3", cover_url="x"))

    assert not done("Песня").extra["sensitive"]
    assert done("Песня", "Эй, сука, прекращай").extra["sensitive"]
    assert done("Не еби мозги").extra["sensitive"]
