import uuid

from hearth.db.fracindex import key_between, keys_after, safe_between
from hearth.db.hlc import HLC, HLCStamp
from hearth.db.ids import uuid7


def test_uuid7_version_and_order():
    ids = [uuid7() for _ in range(2000)]
    assert all(uuid.UUID(i).version == 7 for i in ids)
    assert ids == sorted(ids)
    assert len(set(ids)) == len(ids)


def test_hlc_monotonic_with_frozen_clock():
    c = HLC("dev-a", clock=lambda: 1000)
    a, b = c.now(), c.now()
    assert a < b
    assert HLCStamp.decode(b).counter == 1


def test_hlc_observe_jumps_ahead_of_remote():
    local = HLC("a", clock=lambda: 1000)
    remote = HLC("b", clock=lambda: 5000).now()
    after = local.observe(remote)
    assert after > remote
    assert local.now() > after


def test_fracindex_between_and_append():
    ks = keys_after(None, 50)
    assert ks == sorted(ks)
    m = key_between(ks[3], ks[4])
    assert ks[3] < m < ks[4]
    first = key_between(None, ks[0])
    assert first < ks[0]
    # many inserts at the same place keep working
    lo, hi = ks[0], ks[1]
    for _ in range(100):
        hi = key_between(lo, hi)
        assert lo < hi
    assert safe_between("V", "V") > "V"
