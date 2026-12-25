# Makes core/hearth/recs/sound_prior.json (means, spreads, the matrix, the scale of the mood — no names) from a measured library.
# cd core; HEARTH_DATA=<COPY of the data dir> .venv/bin/python -P ../scripts/sound_prior.py <out.json> [half: only half of the artists, to test on the others]
import json
import sys
import zlib

import numpy as np

from hearth.context import App
from hearth.recs import engine as E
from hearth.recs.mood import _rows
from hearth.recs.sound import TIMBRE, differences, load

app = App()
got = load(app)
with app.db.session() as s:
    taste = E.load_taste(s, app.user_id)
rows = [(taste.tracks[r.id].artists[0], got[r.sha256_audio]) for r in _rows(app)
        if got.get(r.sha256_audio) and r.id in taste.tracks and taste.tracks[r.id].artists]
if len(sys.argv) > 2:
    rows = [r for r in rows if zlib.crc32(r[0].encode()) % 2]
v = np.array([x[:TIMBRE] for _, x in rows], float)
mood = np.array([x[TIMBRE:] for _, x in rows if len(x) > TIMBRE], float)  # quantiles, 5 % apart
mean, std = v.mean(0), v.std(0)
by: dict[str, list[int]] = {}
for i, (a, _) in enumerate(rows):
    by.setdefault(a, []).append(i)
d, k = differences(np.clip((v - mean) / std, -4, 4), list(by.values()))


def short(a):
    return [round(float(q), 3) for q in a]


with open(sys.argv[1], "w", encoding="utf-8") as f:
    json.dump({"mean": short(mean), "std": short(std), "within": [short(q) for q in d / k],
               "mood": [[float(f"{q:.4g}") for q in c] for c in np.quantile(mood, np.linspace(0, 1, 21), axis=0).T]}, f, separators=(",", ":"))
print(len(rows), "songs,", k, "differences")
