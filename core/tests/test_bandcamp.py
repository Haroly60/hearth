from hearth.ingest.canon import Canon
from hearth.ingest.sources.bandcamp import own_songs


def test_only_the_artists_own_page_counts():
    def r(name, band, url="https://x.bandcamp.com/track/a"):
        return {"type": "t", "name": name, "band_name": band, "item_url_path": url}
    c = Canon(title="Angel at My Window", artists=["Shmu"], duration_ms=245_000)
    good = r("Angel At My Window", "Shmu")
    assert own_songs([r("Angel At My Window", "Some Label"), r("Angel At My Window (Remix)", "Shmu"), r("Angel", "Shmu"), good,
                      r("Angel At My Window", "Shmu", "javascript:x"), {**good, "type": "a"}], c) == [good]
