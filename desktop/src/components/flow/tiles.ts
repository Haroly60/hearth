// The covers of a «Поток» scene: which cover each tile shows, one atlas canvas with all the thumbnails, and the way a
// new cover comes in (the tile fades out where the scene allows it, changes, fades in). Dropped with the tab.
import { coverUrl, type Track } from "../../lib/api";
import { LOGO_PARTS } from "../Logo";
import { mulberry32 } from "./scene";
import { css, type RGB } from "./tones";

/** probe for scripts: covers swapped after the first fill, and the frontmost depth any swap happened at */
export const sphereProbe = { swaps: 0, maxZ: -1 };
(globalThis as { __hearthSphere?: typeof sphereProbe }).__hearthSphere = sphereProbe;

/** s for a tile to fade out / in around a change of its cover */
const FADE = 0.7;

function hash(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** Covers for the tiles, best first: recently played → liked → the rest of the library (stable shuffle). Unique covers
 * first; with fewer than n, they repeat as a cycle (never twice in a row). */
export function familiarCovers(tracks: Track[], recent: { id: string }[], n: number, exclude: Set<string> = new Set()): string[] {
  const byId = new Map(tracks.map((t) => [t.id, t]));
  const own = tracks.filter((t) => !t.preview && t.cover);
  const order = [
    ...recent.map((r) => byId.get(r.id)).filter((t): t is Track => !!t && !t.preview),
    ...own.filter((t) => t.liked > 0).sort((a, b) => b.added_at - a.added_at),
    ...own.map((t) => ({ t, k: hash(t.id) })).sort((a, b) => a.k - b.k).map((x) => x.t),
  ];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of order) {
    if (!t.cover || seen.has(t.cover) || exclude.has(t.cover)) continue;
    seen.add(t.cover);
    out.push(t.cover);
    if (out.length >= n) return out;
  }
  if (!out.length) return out;
  const base = out.length;
  for (let i = 0; out.length < n; i++) out.push(out[i % base]);
  return out;
}

/** Which place of the list each tile takes when the list changes: a tile keeps its cover while that cover is still in
 * the list; only the covers that dropped out are replaced by the new ones, so one new play changes a tile or two.
 * `inner`: the first tiles of `order` are the places of honour («Орбита»: the inner ring) — a newcomer from the top of
 * the list sits there, and the oldest one there moves to the seat that got free. */
export function seat(current: (string | null)[], list: string[], order: number[], inner = 0): number[] {
  const places = new Map<string, number[]>();
  list.forEach((h, i) => (places.get(h) ?? places.set(h, []).get(h)!).push(i));
  const out = new Array<number>(current.length).fill(-1);
  const taken = new Set<number>();
  for (const tile of order) {
    const p = current[tile] ? places.get(current[tile]!)?.shift() : undefined;
    if (p === undefined) continue;
    out[tile] = p;
    taken.add(p);
  }
  let next = 0;
  for (const tile of order) {
    if (out[tile] >= 0) continue;
    while (taken.has(next)) next++;
    if (next >= list.length) break;
    out[tile] = next++;
  }
  for (const tile of order.slice(inner)) {
    if (out[tile] < 0 || out[tile] >= inner) continue;
    const oldest = order.slice(0, inner).reduce((a, b) => (out[b] > out[a] ? b : a));
    if (out[oldest] < inner) break;
    [out[tile], out[oldest]] = [out[oldest], out[tile]];
  }
  return out;
}

let logoPaths: { p: Path2D; kind: string; fill: string; opacity: number }[] | null = null;

export type Tiles = ReturnType<typeof makeTiles>;

export function makeTiles(n: number, cell: number, inner = 0) {
  const cols = Math.ceil(Math.sqrt(n + 2));
  const atlas = document.createElement("canvas");
  atlas.width = cols * cell;
  atlas.height = Math.ceil((n + 2) / cols) * cell;
  const g = atlas.getContext("2d")!;
  const MARK = n;
  const BLANK = n + 1;
  const at = (c: number) => [(c % cols) * cell, Math.floor(c / cols) * cell] as const;

  // places are handed out in a fixed shuffle: recent covers (and marks) are spread over the whole scene
  const order = Array.from({ length: n }, (_, i) => i);
  const rnd = mulberry32(20261203);
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  const shown = new Array<string | null>(n).fill(null);
  const want = new Array<string | null>(n).fill(null);
  const ready = new Array<HTMLImageElement | null>(n).fill(null);
  const vis = new Float32Array(n); // 0 hidden … 1 shown
  const loaded = new Array<boolean>(n).fill(false);
  /** 0 = the most recent cover … 1 = the oldest: follows the history slowly, tiles drift outwards as they age */
  const age = new Float32Array(n);
  const ageTo = new Float32Array(n);
  const mark = new Float32Array(n); // 0 = cover, 1 = «new» mark
  const imgs = new Set<HTMLImageElement>();
  let key = "";
  let first = true;
  let marksSet = false;
  let dirty = true;

  order.forEach((tile, k) => (age[tile] = ageTo[tile] = n > 1 ? k / (n - 1) : 0));

  const rounded = (x: number, y: number) => {
    g.beginPath();
    g.roundRect(x + 1, y + 1, cell - 2, cell - 2, cell * 0.1);
  };
  const load = (h: string, done: (img: HTMLImageElement) => void) => {
    const img = new Image();
    imgs.add(img);
    img.decoding = "async";
    img.onload = () => {
      imgs.delete(img);
      done(img);
    };
    img.onerror = () => imgs.delete(img);
    img.src = coverUrl(h, cell)!;
  };
  const paint = (tile: number, img: HTMLImageElement) => {
    const [x, y] = at(tile);
    g.save();
    g.clearRect(x, y, cell, cell);
    rounded(x, y);
    g.clip();
    g.drawImage(img, x, y, cell, cell);
    g.restore();
    img.src = ""; // let the decoded image go now
    loaded[tile] = true;
    dirty = true;
  };

  return {
    n,
    age,
    vis,
    mark,
    /** the tile's own phase, 0…1: small separate movements */
    seed: Float32Array.from({ length: n }, rnd),
    take() {
      const d = dirty;
      dirty = false;
      return d;
    },
    colours(accent: RGB, surface: string) {
      logoPaths ??= LOGO_PARTS.map((x) => ({ p: new Path2D(x.d), kind: x.kind, fill: x.fill, opacity: x.opacity }));
      let [x, y] = at(MARK);
      g.save();
      g.clearRect(x, y, cell, cell);
      rounded(x, y);
      g.clip();
      g.fillStyle = css(accent);
      g.fillRect(x, y, cell, cell);
      const h = cell * 0.62;
      const k = h / 950;
      g.translate(x + (cell - 580 * k) / 2, y + (cell - h) / 2);
      g.scale(k, k);
      // black over the accent at low alpha = a darker shade of the same hue (the parts keep their relative depth)
      g.fillStyle = "#000000";
      for (const p of logoPaths) {
        g.globalAlpha = 0.42 * (p.kind === "stone" ? (p.fill === "#767676" ? 0.75 : 1) : Math.min(1, p.opacity + 0.3));
        g.fill(p.p, "evenodd");
      }
      g.restore();
      [x, y] = at(BLANK);
      g.clearRect(x, y, cell, cell);
      rounded(x, y);
      g.fillStyle = surface;
      g.fill();
      dirty = true;
    },
    assign(list: string[]) {
      const k = list.join();
      if (!list.length || k === key) return;
      key = k;
      const places = seat(want, list, order, inner);
      for (let tile = 0; tile < n; tile++) {
        const p = places[tile];
        const h = p < 0 ? null : list[p];
        if (p >= 0) ageTo[tile] = n > 1 ? Math.min(1, p / (n - 1)) : 0;
        if (first) age[tile] = ageTo[tile];
        if (want[tile] === h) continue;
        want[tile] = h;
        ready[tile] = null;
        if (h)
          load(h, (img) => {
            if (want[tile] === h) ready[tile] = img;
          });
      }
      first = false;
    },
    /** once a frame after drawing; true while something is still changing */
    step(dt: number, calm: boolean, novelty: number, canSwap: (i: number) => boolean, depth?: (i: number) => number): boolean {
      let moving = false;
      const marks = Math.round(novelty * n);
      const jump = calm || dt <= 0;
      for (let i = 0; i < n; i++) {
        // ageing is a drift of a few seconds, it reads as «moved aside»
        const da = ageTo[i] - age[i];
        if (Math.abs(da) > 0.001) {
          age[i] = jump ? ageTo[i] : age[i] + da * Math.min(1, dt / 3);
          moving = true;
        }
        const m = ageTo[i] * (n - 1) >= n - marks - 0.5 ? 1 : 0; // the oldest covers give their place to the marks
        if (mark[i] !== m) {
          const st = jump || !marksSet ? 1 : dt / FADE;
          mark[i] = m > mark[i] ? Math.min(m, mark[i] + st) : Math.max(m, mark[i] - st);
          moving = true;
        }
        const img = ready[i];
        if (img && (shown[i] === null || canSwap(i) || calm)) {
          vis[i] = shown[i] === null || jump ? 0 : Math.max(0, vis[i] - dt / FADE);
          if (vis[i] === 0) {
            if (shown[i] !== null) {
              sphereProbe.swaps++;
              if (depth) sphereProbe.maxZ = Math.max(sphereProbe.maxZ, depth(i));
            }
            shown[i] = want[i];
            ready[i] = null;
            paint(i, img);
          }
          moving = true;
        } else if (vis[i] < 1 && (loaded[i] || mark[i] > 0)) {
          vis[i] = jump ? 1 : Math.min(1, vis[i] + dt / FADE);
          moving = true;
        }
      }
      marksSet = true;
      return moving;
    },
    /** tile i into the current transform at (x, y) = its top left corner */
    draw(to: CanvasRenderingContext2D, i: number, x: number, y: number, w: number, h: number, alpha: number, markAlpha = 1) {
      const a = alpha * vis[i];
      if (a < 0.004) return;
      const m = mark[i] * (markAlpha > 0 ? 1 : 0);
      if (m < 1) {
        const [ux, uy] = at(loaded[i] ? i : BLANK);
        to.globalAlpha = a * (1 - m);
        to.drawImage(atlas, ux, uy, cell, cell, x, y, w, h);
      }
      if (m > 0) {
        const [ux, uy] = at(MARK);
        to.globalAlpha = a * m * markAlpha;
        to.drawImage(atlas, ux, uy, cell, cell, x, y, w, h);
      }
    },
    /** a calm card with the mark: something that has no cover of its own */
    drawMark(to: CanvasRenderingContext2D, x: number, y: number, s: number, alpha: number) {
      for (const [c, a] of [[BLANK, 1], [MARK, 0.28]]) {
        const [ux, uy] = at(c);
        to.globalAlpha = alpha * a;
        to.drawImage(atlas, ux, uy, cell, cell, x, y, s, s);
      }
    },
    free() {
      ready.fill(null);
      for (const im of imgs) {
        im.onload = null;
        im.src = "";
      }
      imgs.clear();
      atlas.width = atlas.height = 0; // free the atlas right away
    },
  };
}
