"""Old external-API responses are pruned (TTL, then a size cap oldest-first) and the DB file is compacted."""
from hearth.db.models import HttpCache
from hearth.db.ops import now_ms
from hearth.metadata.http import DAY, compact_if_worth, prune_cache


def test_prune_ttl_then_size_cap_oldest_first(app):
    now = now_ms()
    with app.db.session() as s:
        s.add(HttpCache(key="expired", status=200, body="x" * 1000, fetched_at=now - 31 * DAY))
        for i in range(10):  # 10 × 100 KB, i = 0 is the oldest
            s.add(HttpCache(key=f"k{i}", status=200, body="y" * 100_000, fetched_at=now - (10 - i) * 1000))
    rows, size = prune_cache(app.db, max_bytes=500_000)  # → down to 80 % = 400 KB
    assert rows == 7 and size == 1000 + 6 * 100_000
    with app.db.session() as s:
        assert sorted(k for (k,) in s.query(HttpCache.key)) == ["k6", "k7", "k8", "k9"]  # the newest stay
    assert prune_cache(app.db, max_bytes=500_000) == (0, 0)


def test_compact_only_when_worth_it(app):
    with app.db.session() as s:
        for i in range(40):
            s.add(HttpCache(key=f"b{i}", status=200, body="z" * 100_000, fetched_at=now_ms()))
    assert not compact_if_worth(app.db)  # nothing freed yet
    prune_cache(app.db, max_bytes=0)
    assert compact_if_worth(app.db, min_free=1_000_000)
    assert not compact_if_worth(app.db, min_free=1_000_000)
