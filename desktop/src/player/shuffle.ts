// Shuffle algorithms (SPEC §7.4).

export interface ShuffleItem {
  id: string;
  artist: string;
  album: string | null;
  liked: number;
}

function fisherYates<T>(a: T[], rnd: () => number): T[] {
  const out = a.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export function randomShuffle<T>(items: T[], rnd = Math.random): T[] {
  return fisherYates(items, rnd);
}

/**
 * "Slot distribution" (Spotify 2014): every artist's songs are spread evenly over the whole list
 * with a random phase, so the same artist never clusters. Inside an artist, albums are spread the
 * same way. Recently played tracks get pushed towards the end.
 */
export function smartShuffle<T extends ShuffleItem>(
  items: T[],
  recent: Map<string, number> = new Map(), // id -> recency weight 0..1 (1 = just played)
  rnd = Math.random,
): T[] {
  const byArtist = new Map<string, T[]>();
  for (const it of items) {
    const k = it.artist.toLowerCase();
    if (!byArtist.has(k)) byArtist.set(k, []);
    byArtist.get(k)!.push(it);
  }
  const placed: { it: T; pos: number }[] = [];
  for (const group of byArtist.values()) {
    const ordered = spreadAlbums(group, rnd);
    const n = ordered.length;
    const phase = rnd() / n;
    ordered.forEach((it, i) => {
      const jitter = (rnd() - 0.5) * (0.2 / n);
      let pos = phase + i / n + jitter;
      const r = recent.get(it.id) ?? 0;
      pos += r * 0.6; // recently played: later in the list
      placed.push({ it, pos });
    });
  }
  placed.sort((a, b) => a.pos - b.pos);
  return placed.map((p) => p.it);
}

function spreadAlbums<T extends ShuffleItem>(group: T[], rnd: () => number): T[] {
  const byAlbum = new Map<string, T[]>();
  for (const it of group) {
    const k = it.album ?? "";
    if (!byAlbum.has(k)) byAlbum.set(k, []);
    byAlbum.get(k)!.push(it);
  }
  const placed: { it: T; pos: number }[] = [];
  for (const g of byAlbum.values()) {
    const shuffled = fisherYates(g, rnd);
    const n = shuffled.length;
    const phase = rnd() / n;
    shuffled.forEach((it, i) => placed.push({ it, pos: phase + i / n }));
  }
  placed.sort((a, b) => a.pos - b.pos);
  return placed.map((p) => p.it);
}

/** "Чаще любимые": weighted random order (Efraimidis–Spirakis), weight by like/dislike. */
export function favoritesShuffle<T extends ShuffleItem>(items: T[], rnd = Math.random): T[] {
  const w = (it: T) => (it.liked > 0 ? 4 : it.liked < 0 ? 0.15 : 1);
  return items
    .map((it) => ({ it, key: Math.pow(rnd(), 1 / w(it)) }))
    .sort((a, b) => b.key - a.key)
    .map((x) => x.it);
}

/**
 * Weighted rotation for an endlessly repeating context (shuffle + repeat all).
 * A track's chance grows with the number of plays since it last played: just played -> 0,
 * after a full lap -> 1 (quadratic ramp, so recent tracks stay unlikely for a while).
 * `lastPlay` maps id -> play counter value when it last played; `clock` is the current counter.
 */
export function rotationWeight(lastPlay: number | undefined, clock: number, poolSize: number): number {
  if (lastPlay === undefined) return 1;
  // since = 1 means "it is the track playing right now"
  const since = clock - lastPlay;
  if (since <= 1) return 0;
  const lap = Math.max(1, poolSize - 1);
  return Math.min(1, (since - 1) / lap) ** 2;
}

export function pickRotation<T extends { id: string }>(
  pool: T[],
  lastPlay: Map<string, number>,
  clock: number,
  rnd = Math.random,
): T | null {
  if (!pool.length) return null;
  const w = pool.map((t) => rotationWeight(lastPlay.get(t.id), clock, pool.length));
  const total = w.reduce((a, b) => a + b, 0);
  if (total <= 0) return pool[Math.floor(rnd() * pool.length)];
  let r = rnd() * total;
  for (let i = 0; i < pool.length; i++) {
    r -= w[i];
    if (r <= 0) return pool[i];
  }
  return pool[pool.length - 1];
}
