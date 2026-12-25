// Interfaces («Наборы» before 2026-12-20): the visualizer and the whole «Расположение» under one name. Not the colours:
// they stay whatever interface is on (owner 2026-12-20).
// Two come with Hearth: «Упрощённый» (a new install starts with it) and «Базовый» (everything Hearth has). They are
// never changed: the first change of one becomes the user's own interface, and it is kept up to date from then on —
// nothing has to be saved by hand, switching away loses nothing (owner 2026-12-20). Per device, like the layout itself.
// Not in it: animations, page memory, the window's panels (they are about the computer, not the look).
import { create } from "zustand";

import { allZones, type Item, knownWidgets, useLayout, type Zone, zoneDef, ZONES } from "./layout";
import { useUI, VIZ_STYLES, type VizCover, type VizStyleName } from "./nav";
import { useToast } from "./toast";

export interface Look {
  viz: { style: VizStyleName; scale: number; cover?: VizCover; /** sets saved before «cover» */ disk?: boolean; coverBg: boolean };
  /** «Простые страницы» (lib/nav.ts) */
  plain?: boolean;
  zones: Partial<Record<Zone, Item[]>>;
  known: Partial<Record<Zone, string[]>>;
}
export interface SavedLook {
  id: string;
  name: string;
  look: Look;
}

/** «Базовый»: the owner's own interface (2026-12-20), without its colours.
 * «Главная» of both: the calm tiles between the rows of large covers (owner: «слишком много больших цветных штук»). Not the defaults of the catalog (lib/layout.ts):
 * those stay as they were, so who never changed anything keeps the page they know */
export const STANDARD: Look = {
  viz: { style: "dots", scale: 0.75, cover: "disk", coverBg: false },
  zones: {
    // owner 2026-12-25: search and «Поток» are on «Главная», not in the sidebar too; the search stands to the right of the greeting
    sidebar: [{ id: "home" }, { id: "library" }, { id: "stats" }, { id: "review" }, { id: "favorites" }, { id: "search", hidden: true }, { id: "flow", hidden: true }],
    // owner 2026-12-21: the podium on steps, each one's photo as a cloud behind them, right after the new releases; the moods in the «Поток» card; 2026-12-23: the card on the blurred cover, no format and bitrate in the player
    home: [{ id: "greeting" }, { id: "search", beside: true }, { id: "flow", opts: { moods: true, bg: "covers" } }, { id: "new-releases" }, { id: "top-artists", opts: { view: "podium", steps: true, glow: true } }, { id: "recent", opts: { count: 12 } }, { id: "added-albums" }],
    flow: [{ id: "hero", opts: { view: "cover", fog: true } }, { id: "history" }, { id: "discoveries", beside: true }],
    player: [{ id: "quality", hidden: true }, { id: "viz" }, { id: "lyrics" }, { id: "flow" }, { id: "volume" }, { id: "queue", opts: { side: "right" } }],
    // owner 2026-12-21: the header picture, blurred
    artist: [{ id: "about", opts: { bg: "blur" } }, { id: "albums" }, { id: "appears" }, { id: "discography" }, { id: "soundcloud" }, { id: "youtube" }, { id: "tracks" }],
  },
  known: knownWidgets(), // what it leaves out is not «new in this version»
};

/** «Упрощённый» (owner 2026-12-20): one page to use — search, «Поток», what played, what is new; nothing twice. What is
 * left out of a list is hidden, not gone: «Расположение» has it. */
export const SIMPLE: Look = {
  ...STANDARD,
  zones: {
    sidebar: [
      { id: "home" },
      { id: "library" },
      { id: "review", opts: { mine: true } }, // the number: only what the listener adds, not the whole library's duplicates
      { id: "search", hidden: true }, // a block of «Главная»
      { id: "flow", hidden: true }, // the card on «Главная»
      { id: "friends", hidden: true },
      { id: "stats", hidden: true },
      { id: "favorites" },
    ],
    home: [
      { id: "search" },
      { id: "flow", opts: { moods: true } },
      { id: "new-releases" },
      { id: "recent", opts: { count: 12 } },
      { id: "top-artists", opts: { view: "row", count: 20 } },
    ],
    player: [
      { id: "quality", hidden: true },
      { id: "viz" },
      { id: "lyrics" },
      { id: "flow" },
      { id: "volume" },
      { id: "queue", opts: { side: "right" } },
    ],
    // no description from Genius (owner 2026-12-21)
    artist: [{ id: "about", opts: { bio: "off" } }, { id: "tracks" }, { id: "albums" }, { id: "discography" }, { id: "youtube" }, { id: "appears", hidden: true }, { id: "soundcloud", hidden: true }],
  },
  known: knownWidgets(),
};

export const BUILT_IN: (SavedLook & { hint: string })[] = [
  { id: "simple", name: "Упрощённый", hint: "Всё главное на одной странице: поиск, «Поток», новинки, недавнее и исполнители.", look: SIMPLE },
  { id: "base", name: "Базовый", hint: "Приветствие и поиск в одной строке, «Поток», новинки, топ исполнителей и статистика.", look: STANDARD },
];

export function currentLook(): Look {
  const u = useUI.getState();
  return structuredClone({
    viz: { style: u.vizStyle, scale: u.vizScale, cover: u.vizCover, coverBg: u.coverBg },
    plain: u.plain,
    zones: useLayout.getState().zones,
    known: knownWidgets(),
  });
}

const coverOf = (v: Look["viz"]): VizCover => v.cover ?? (v.disk === false ? "round" : "disk");
/** «Любимое» folded in the sidebar is kept with the layout, but it is a state, not a look */
const isFolded = () => useLayout.getState().zones.sidebar.find((i) => i.id === "favorites")?.opts?.folded;

/** one form for comparing: how the look is shown, whatever version saved it */
function shown(l: Look): string {
  const zones = Object.entries(allZones(l.zones, l.known)).map(([z, items]) => [
    z,
    items.map(({ id, hidden, beside, opts }) => {
      const defs = zoneDef(z as Zone).widgets.find((w) => w.id === id)?.opts ?? [];
      const o = Object.entries(opts ?? {}).filter(([k, v]) => k !== "folded" && defs.find((d) => d.key === k)?.def !== v).sort(([a], [b]) => (a < b ? -1 : 1));
      return [id, !!hidden, !!beside, o];
    }),
  ]);
  return JSON.stringify([l.viz.style, l.viz.scale, coverOf(l.viz), l.viz.coverBg, !!l.plain, zones]);
}
export const sameLook = (a: Look, b: Look) => shown(a) === shown(b);

function put(l: Look) {
  const u = useUI.getState();
  u.setVizStyle(l.viz.style);
  u.setVizScale(l.viz.scale);
  u.setVizCover(coverOf(l.viz));
  u.setCoverBg(l.viz.coverBg);
  u.setPlain(!!l.plain);
  const folded = isFolded();
  useLayout.getState().replaceAll(structuredClone(l.zones), l.known);
  if (folded) useLayout.getState().setOpt("sidebar", "favorites", "folded", true);
}

const KEY = "hearth.looks.v1";
const ACTIVE = "hearth.look.active";
const MINE = "Мой интерфейс";
const load = (): SavedLook[] => {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x) => x?.id && x.name && x.look?.viz && x.look.zones) : [];
  } catch {
    return [];
  }
};
const read = (k: string) => {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
};
const store = (k: string, v: string) => {
  try {
    localStorage.setItem(k, v);
  } catch {
    /* ignore */
  }
};

interface Looks {
  /** the user's own */
  looks: SavedLook[];
  /** which one is on: BUILT_IN or one of `looks` */
  active: string;
  /** the current look apart, under this name; from here on this one is kept up to date */
  save(name: string): void;
  rename(id: string, name: string): void;
  remove(id: string): void;
}

const clean = (name: string) => name.trim().replace(/\s+/g, " ").slice(0, 40);
/** «Мой интерфейс», «Мой интерфейс 2»… */
function freeName(want: string, looks: SavedLook[]): string {
  const taken = new Set([...looks, ...BUILT_IN].map((l) => l.name.toLowerCase()));
  let name = want;
  for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${want} ${n}`;
  return name;
}

const write = (looks: SavedLook[]) => {
  useLooks.setState({ looks });
  store(KEY, JSON.stringify(looks));
};
const setActive = (active: string) => {
  useLooks.setState({ active });
  store(ACTIVE, active);
};
const add = (want: string, look: Look): SavedLook => {
  const { looks } = useLooks.getState();
  const l = { id: crypto.randomUUID(), name: freeName(clean(want) || MINE, looks), look };
  write([...looks, l]);
  return l;
};

export const useLooks = create<Looks>(() => ({
  looks: load(),
  active: read(ACTIVE) ?? "",
  save(raw) {
    if (!clean(raw)) return;
    keepChanges();
    setActive(add(raw, currentLook()).id);
  },
  rename(id, raw) {
    const { looks } = useLooks.getState();
    if (!clean(raw)) return;
    const name = freeName(clean(raw), looks.filter((l) => l.id !== id));
    write(looks.map((l) => (l.id === id ? { ...l, name } : l)));
  },
  remove(id) {
    const { looks, active } = useLooks.getState();
    const gone = looks.find((l) => l.id === id);
    if (!gone) return;
    const was = active === id;
    if (was) keepChanges();
    const full = useLooks.getState().looks.find((l) => l.id === id)!;
    write(useLooks.getState().looks.filter((l) => l.id !== id));
    if (was) {
      setActive("base");
      put(STANDARD);
    }
    useToast.getState().show({
      text: `«${gone.name}» удалён${was ? ", включён «Базовый»" : ""}`,
      action: {
        label: "Вернуть",
        run: () => {
          write([...useLooks.getState().looks, full]);
          if (was) turnOnLook(full);
        },
      },
    });
  },
}));

const find = (id: string): SavedLook | undefined => [...BUILT_IN, ...useLooks.getState().looks].find((l) => l.id === id);

/** What was changed goes into the interface that is on; a built-in one stays as it is, the changes become a new one. */
function keepChanges() {
  clearTimeout(timer);
  const { active, looks } = useLooks.getState();
  const on = find(active);
  if (!on) return;
  const now = currentLook();
  if (sameLook(now, on.look)) return;
  if (looks.includes(on)) return write(looks.map((l) => (l === on ? { ...l, look: now } : l)));
  const mine = add(MINE, now);
  setActive(mine.id);
  if (!useToast.getState().toast) useToast.getState().show({ text: `Это теперь твой интерфейс: «${mine.name}». «${on.name}» остался в настройках` });
}

function turnOnLook(l: SavedLook) {
  setActive(l.id);
  put(l.look);
}

/** one click there, one click back */
export function applyLook(l: SavedLook) {
  keepChanges();
  const before = find(useLooks.getState().active);
  turnOnLook(l);
  useToast.getState().show({ text: `Интерфейс: «${l.name}»`, action: before && before.id !== l.id ? { label: "Вернуть", run: () => applyLook(find(before.id) ?? before) } : undefined }, 10_000);
}

let timer: ReturnType<typeof setTimeout> | undefined;
/** Once, before the first render. `fresh`: nothing of Hearth was in the window's storage = a new install. */
export function startLooks(fresh: boolean, wanted?: string) {
  const { active } = useLooks.getState();
  const builtIn = BUILT_IN.find((l) => l.id === active);
  if (fresh) {
    const first = BUILT_IN.find((l) => l.id === wanted) ?? BUILT_IN[0];
    turnOnLook(first);
    if (first.id === "simple") useUI.getState().setQueueOpen(false);
  } else if (builtIn) {
    if (!sameLook(currentLook(), builtIn.look)) put(builtIn.look); // it changed with this version of Hearth
  } else if (!find(active)) {
    // used before there were interfaces: what is on the screen stays exactly as it was, under a name of its own
    const now = currentLook();
    const known = [BUILT_IN[1], ...useLooks.getState().looks].find((l) => sameLook(l.look, now));
    setActive(known?.id ?? add(MINE, now).id);
  }
  const later = () => {
    clearTimeout(timer);
    timer = setTimeout(keepChanges, 500);
  };
  useLayout.subscribe(later);
  useUI.subscribe((s, p) => (s.vizStyle !== p.vizStyle || s.vizScale !== p.vizScale || s.vizCover !== p.vizCover || s.coverBg !== p.coverBg || s.plain !== p.plain) && later());
  window.addEventListener("beforeunload", keepChanges);
}

// ---------------------------------------------------------------- somebody else's interface: a text to send

const MARK = "hearth-look:1:";

const pack = async (bytes: Uint8Array, s: CompressionStream | DecompressionStream) =>
  new Uint8Array(await new Response(new Blob([bytes as BlobPart]).stream().pipeThrough(s)).arrayBuffer());

export async function lookCode(l: { name: string; look: Look }): Promise<string> {
  const z = await pack(new TextEncoder().encode(JSON.stringify({ name: l.name, look: l.look })), new CompressionStream("deflate-raw"));
  let bin = "";
  for (const b of z) bin += String.fromCharCode(b);
  return MARK + btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** null: not a Hearth interface. It comes from another person: only what this version knows is taken. */
export async function readLook(text: string): Promise<{ name: string; look: Look } | null> {
  const m = /hearth-look:1:([A-Za-z0-9_-]{1,200000})/.exec(text);
  if (!m) return null;
  try {
    const bin = atob(m[1].replace(/-/g, "+").replace(/_/g, "/"));
    const v = JSON.parse(new TextDecoder().decode(await pack(Uint8Array.from(bin, (c) => c.charCodeAt(0)), new DecompressionStream("deflate-raw"))));
    return v?.look ? { name: clean(String(v.name ?? "")) || "Интерфейс от друга", look: safeLook(v.look) } : null;
  } catch {
    return null;
  }
}

export function addLook(l: { name: string; look: Look }) {
  applyLook(add(l.name, l.look));
}

function safeLook(l: Partial<Look>): Look {
  const v: Partial<Look["viz"]> = l.viz ?? {};
  const zones: Look["zones"] = {};
  for (const { zone } of ZONES) {
    const items = safeZone(zone, (l.zones as Record<string, unknown> | undefined)?.[zone]);
    if (items) zones[zone] = items;
  }
  const known: Look["known"] = {};
  for (const { zone } of ZONES) {
    const k = (l.known as Record<string, unknown> | undefined)?.[zone];
    if (Array.isArray(k)) known[zone] = k.filter((x): x is string => typeof x === "string");
  }
  return {
    viz: {
      style: VIZ_STYLES.includes(String(v.style)) ? v.style! : STANDARD.viz.style,
      scale: typeof v.scale === "number" && v.scale >= 0.2 && v.scale <= 1 ? v.scale : STANDARD.viz.scale,
      cover: v.cover === "round" || v.cover === "square" ? v.cover : "disk",
      coverBg: v.coverBg !== false,
    },
    plain: l.plain === true,
    zones,
    known,
  };
}

function safeZone(z: Zone, raw: unknown): Item[] | null {
  if (!Array.isArray(raw)) return null;
  const def = zoneDef(z);
  const out: Item[] = [];
  for (const i of raw as Partial<Item>[]) {
    const w = def.widgets.find((x) => x.id === i?.id);
    if (!w || out.some((x) => x.id === w.id)) continue;
    const opts: NonNullable<Item["opts"]> = {};
    for (const o of w.opts ?? []) {
      const val = i.opts?.[o.key];
      const ok =
        o.kind === "toggle" ? typeof val === "boolean" : o.kind === "select" ? o.choices.some(([c]) => c === val) : typeof val === "number" && val >= o.min && val <= o.max;
      if (ok) opts[o.key] = val!;
    }
    out.push({ id: w.id, ...(i.hidden === true && !w.fixed ? { hidden: true } : {}), ...(i.beside === true ? { beside: true } : {}), ...(Object.keys(opts).length ? { opts } : {}) });
  }
  return out.filter((i) => !i.hidden).length >= (def.minVisible ?? 0) ? out : null;
}
