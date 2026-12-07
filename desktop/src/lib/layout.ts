// Customisable layout (owner 2026-12-06, like noctalia's «Bar → Widget list»): every zone of the app is an
// ordered list of items (widgets) that can be moved, hidden, removed / added back and configured.
// Per device: localStorage only (a laptop and a big monitor want different pages), never synced.
// Editor: Настройки → «Расположение» (components/LayoutEditor.tsx).
import { create } from "zustand";

export type Zone = "sidebar" | "favorites" | "library" | "home" | "flow" | "player" | "artist" | "stats";

export interface Item {
  id: string; // a catalog id (one per zone)
  hidden?: boolean;
  opts?: Record<string, string | number | boolean>;
}

type OptBase = {
  key: string;
  label: string;
  hint?: string;
  /** shown only when it means something (owner 2026-12-06: «строк» in a sideways row was a contradiction);
   * `get` reads the item's other options (with defaults) */
  when?: (get: (key: string) => string | number | boolean, item: Item) => boolean;
  /** rare ones: folded under this name */
  group?: string;
};
export type Opt = OptBase &
  (
    | {
        kind: "select";
        choices: [string, string][];
        def: string;
        /** only the choices visible in that zone (+ ones not in it, «Всё вместе») */ onlyVisibleIn?: Zone;
      }
    | { kind: "toggle"; def: boolean }
    | {
        kind: "number";
        min: number;
        max: number;
        step: number;
        def: number;
        unit?: string;
        /** a slider instead of a field */
        slider?: boolean;
      }
  );

export interface Widget {
  id: string;
  label: string;
  hint?: string;
  opts?: Opt[];
  /** in the zone by default (false: only through «+ Добавить») */
  initial?: boolean;
  /** cannot be removed (it can still be hidden) */
  keep?: boolean;
  /** neither removed nor hidden: the page needs it («Поток» → start + slider) */
  fixed?: boolean;
}

export interface ZoneDef {
  zone: Zone;
  title: string;
  hint?: string;
  widgets: Widget[];
  /** at least one item stays visible */
  minVisible?: number;
}

// ---------------------------------------------------------------- catalogs (filled by the zones' own modules)

const V: Record<string, string> = {
  row: "Лента (листается вбок)",
  grid: "Сетка в несколько строк",
  list: "Список",
  rank: "Рейтинг",
};
const pick = (...ids: string[]): [string, string][] => ids.map((i) => [i, V[i] ?? i]);
const view = (def: string, choices: [string, string][]): Opt => ({
  key: "view",
  label: "Вид",
  kind: "select",
  choices,
  def,
});
/** «Сетка» only: rows before «Показать все» (a sideways row / a list has no rows to set) */
const rows = (def = 2): Opt => ({
  key: "rows",
  label: "Строк до «Показать все»",
  kind: "number",
  min: 1,
  max: 6,
  step: 1,
  def,
  when: (get) => get("view") === "grid",
});
/** how many items there are at all (the podium is always three) */
const count = (def: number, max = 50): Opt => ({
  key: "count",
  label: "Сколько всего",
  kind: "number",
  min: 3,
  max,
  step: 1,
  def,
  when: (get) => get("view") !== "podium",
});

/** «Поток»: a drawn scene, not the card */
const picture = (get: (key: string) => string | number | boolean) => get("view") !== "card";

export const ZONES: ZoneDef[] = [
  {
    zone: "sidebar",
    title: "Боковая панель",
    hint: "«Настройки» всегда внизу.",
    minVisible: 1,
    widgets: [
      { id: "home", label: "Главная", initial: true },
      { id: "search", label: "Поиск", initial: true },
      { id: "flow", label: "Поток", initial: true },
      { id: "library", label: "Библиотека", initial: true },
      { id: "friends", label: "Друзья", hint: "обмен треками", initial: true },
      { id: "stats", label: "Статистика", initial: true },
      {
        id: "review",
        label: "Проверить",
        initial: true,
        // only for a hidden item: a visible one is always there
        opts: [
          {
            key: "whenNeeded",
            label: "Появляться, когда есть что проверить",
            kind: "toggle",
            def: true,
            when: (_, item) => !!item.hidden,
          },
        ],
      },
      { id: "lib-artists", label: "Исполнители", hint: "вкладка Библиотеки" },
      { id: "lib-albums", label: "Альбомы", hint: "вкладка Библиотеки" },
      { id: "lib-playlists", label: "Плейлисты", hint: "вкладка Библиотеки" },
      { id: "lib-liked", label: "Любимые треки", hint: "вкладка Библиотеки" },
      { id: "lib-tracks", label: "Все треки", hint: "вкладка Библиотеки" },
      {
        id: "favorites",
        label: "Любимое",
        hint: "исполнители, альбомы, плейлисты",
        initial: true,
        opts: [
          {
            key: "filter",
            label: "Открыто сначала",
            kind: "select",
            choices: [
              ["all", "Всё вместе"],
              ["artist", "Исполнители"],
              ["album", "Альбомы"],
              ["playlist", "Плейлисты"],
            ],
            def: "all",
            onlyVisibleIn: "favorites", // a filter button hidden in «Любимое: фильтры» cannot be the one open
          },
          {
            key: "collapsible",
            label: "Сворачивается кликом по заголовку",
            kind: "toggle",
            def: true,
          },
          {
            key: "liked",
            label: "«Любимые треки» в списке",
            kind: "toggle",
            def: true,
          },
        ],
      },
    ],
  },
  {
    zone: "favorites",
    title: "Любимое: фильтры",
    hint: "Кнопки над списком «Любимое». Скрытая кнопка убирает и её записи из списка.",
    minVisible: 1,
    widgets: [
      { id: "artist", label: "Исполнители", initial: true },
      { id: "album", label: "Альбомы", initial: true },
      { id: "playlist", label: "Плейлисты", initial: true },
    ],
  },
  {
    zone: "library",
    title: "Библиотека: вкладки",
    hint: "Первая видимая открывается по умолчанию. Скрытая вкладка всё равно откроется, если она закреплена в боковой панели.",
    minVisible: 1,
    widgets: [
      { id: "tracks", label: "Треки", initial: true },
      { id: "albums", label: "Альбомы", initial: true },
      { id: "artists", label: "Исполнители", initial: true },
      { id: "liked", label: "Любимые", initial: true },
      { id: "playlists", label: "Плейлисты", initial: true },
    ],
  },
  {
    zone: "home",
    title: "Главная",
    minVisible: 1,
    widgets: [
      { id: "flow", label: "Поток", hint: "карточка запуска", initial: true },
      {
        id: "new-releases",
        label: "Новые релизы",
        hint: "ваших исполнителей",
        initial: true,
        opts: [view("row", pick("row", "grid")), rows(2)],
      },
      {
        id: "top-artists",
        label: "Топ исполнителей",
        hint: "по времени прослушивания",
        initial: true,
        opts: [view("podium", [["podium", "Подиум (тройка лидеров)"], ...pick("rank", "row", "grid")]), rows(2), count(10, 30)],
      },
      {
        id: "recent",
        label: "Недавно играло",
        initial: true,
        opts: [view("tiles", [["tiles", "Плитки (в 2–4 столбца)"], ...pick("row", "grid", "list")]), rows(2), count(8, 40)],
      },
      {
        id: "added-albums",
        label: "Добавленные альбомы",
        hint: "недавно в библиотеке",
        initial: true,
        opts: [view("row", pick("row", "grid")), rows(2), count(30, 60)],
      },
      {
        id: "playlists",
        label: "Плейлисты",
        opts: [view("row", pick("row", "grid", "list")), rows(1)],
      },
      {
        id: "fav-albums",
        label: "Любимые альбомы",
        hint: "отмеченные сердечком",
        opts: [view("row", pick("row", "grid", "list")), rows(2)],
      },
      {
        id: "fav-artists",
        label: "Любимые исполнители",
        hint: "отмеченные сердечком",
        opts: [view("row", pick("row", "grid", "list")), rows(2)],
      },
      {
        id: "liked-tracks",
        label: "Любимые треки",
        opts: [
          // no «Сколько всего» (owner 2026-12-06): every liked track; a long list opens with «Показать все»
          view("list", pick("list", "rank", "row", "grid")),
          rows(2),
          {
            key: "order",
            label: "Порядок",
            kind: "select",
            choices: [
              ["added", "Недавно добавленные"],
              ["plays", "Чаще слушаю"],
            ],
            def: "added",
          },
        ],
      },
      {
        id: "top-tracks",
        label: "Топ треков",
        hint: "по прослушиваниям",
        opts: [view("rank", pick("rank", "list", "row", "grid")), rows(2), count(10, 50)],
      },
      {
        id: "discoveries",
        label: "Новые находки",
        hint: "из «Потока»",
        opts: [count(8, 30)],
      },
    ],
  },
  {
    zone: "flow",
    title: "Поток",
    minVisible: 1,
    widgets: [
      {
        id: "hero",
        label: "Поток",
        hint: "запуск и ползунок",
        initial: true,
        fixed: true,
        opts: [
          {
            key: "view",
            label: "Вид",
            kind: "select",
            choices: [
              ["sphere", "Шар"],
              ["wave", "Волна из точек (проба)"],
              ["cover", "Обложка из точек (проба)"],
              ["card", "Без картинки (карточка)"],
            ],
            def: "sphere",
          },
          { key: "fog", label: "Туман", kind: "toggle", def: false, when: (get) => get("view") === "sphere" },
          { key: "glass", label: "Стекло шара", kind: "toggle", def: true, when: (get) => get("view") === "sphere" },
          { key: "dots", label: "Точки по сторонам", kind: "toggle", def: true, when: (get) => get("view") === "sphere" || get("view") === "cover" },
          {
            key: "covers",
            label: "Обложки",
            kind: "select",
            choices: [
              ["none", "Нет"],
              ["few", "Мало"],
              ["normal", "Обычно"],
              ["many", "Много"],
            ],
            def: "none",
            when: (get) => get("view") === "sphere",
          },
          {
            key: "spin",
            label: "Движение",
            kind: "select",
            choices: [
              ["slow", "Медленное"],
              ["normal", "Обычное"],
              ["fast", "Быстрое"],
            ],
            def: "normal",
            when: picture,
          },
          { key: "react", label: "Реакция на музыку", kind: "number", min: 0, max: 200, step: 10, def: 100, unit: "%", slider: true, when: picture },
          { key: "motion", label: "Размах анимаций", kind: "number", min: 0, max: 200, step: 10, def: 100, unit: "%", slider: true, when: picture },
          ...(
            [
              ["bass", "Бас: размер и толчки"],
              ["mid", "Середина: форма и течение"],
              ["high", "Верха: искры и точки"],
              ["level", "Громкость: общая яркость"],
            ] as const
          ).map(
            ([key, label]): Opt => ({ key, label, kind: "toggle", def: true, group: "Тонкая настройка", when: (get) => picture(get) && Number(get("react")) > 0 }),
          ),
          { key: "events", label: "Редкие события", hint: "смена трека, сильный удар", kind: "toggle", def: true, group: "Тонкая настройка", when: picture },
          { key: "waves", label: "Кнопки волн", hint: "новинки, спокойное, энергичное, случайный трек…", kind: "toggle", def: true },
        ],
      },
      {
        id: "history",
        label: "Недавно в Потоке",
        initial: true,
        opts: [count(20, 40)],
      },
      {
        id: "discoveries",
        label: "Новые находки",
        initial: true,
        opts: [count(20, 40)],
      },
    ],
  },
  {
    zone: "player",
    title: "Плеер: кнопки справа",
    widgets: [
      {
        id: "quality",
        label: "Формат и битрейт",
        hint: "видно только в широком окне",
        initial: true,
      },
      { id: "viz", label: "Визуализатор", initial: true },
      { id: "lyrics", label: "Текст", initial: true },
      { id: "flow", label: "Поток от трека", initial: true },
      { id: "volume", label: "Громкость", initial: true },
      { id: "queue", label: "Очередь", initial: true },
    ],
  },
  {
    zone: "artist",
    title: "Страница исполнителя",
    hint: "Кнопка «Сначала треки / альбомы» на странице двигает «Треки» в начало или в конец.",
    minVisible: 1,
    widgets: [
      { id: "tracks", label: "Треки", initial: true },
      { id: "albums", label: "Альбомы в библиотеке", initial: true },
      {
        id: "appears",
        label: "Встречается в",
        hint: "чужие альбомы",
        initial: true,
      },
      {
        id: "discography",
        label: "Дискография",
        hint: "Deezer: чего нет в библиотеке",
        initial: true,
      },
    ],
  },
  {
    zone: "stats",
    title: "Статистика",
    minVisible: 1,
    widgets: [
      { id: "tiles", label: "Плитки с итогами", initial: true },
      { id: "days", label: "По дням", initial: true },
      { id: "hours", label: "По часам", initial: true },
      { id: "tops", label: "Топы", initial: true },
      { id: "skips", label: "Пропуски", initial: true },
      { id: "affinity", label: "Ближе всего сейчас", initial: true },
      { id: "sources", label: "Источники", initial: true },
      { id: "genres", label: "Жанры", initial: true },
    ],
  },
];

export const zoneDef = (z: Zone) => ZONES.find((d) => d.zone === z)!;
const widgetDef = (z: Zone, id: string) => zoneDef(z).widgets.find((w) => w.id === id);

export const knownWidgets = () => Object.fromEntries(ZONES.map((d) => [d.zone, d.widgets.map((w) => w.id)])) as Record<Zone, string[]>;

const defaults = (z: Zone): Item[] =>
  zoneDef(z)
    .widgets.filter((w) => w.initial)
    .map((w) => ({ id: w.id }));

/** saved items of the zone that still exist + widgets that are new in this version and on by default */
function normalise(z: Zone, saved: Item[] | undefined, known: string[] | undefined): Item[] {
  if (!saved) return defaults(z);
  const def = zoneDef(z);
  const out = saved.filter((i) => def.widgets.some((w) => w.id === i.id));
  def.widgets.forEach((w, k) => {
    if (!w.initial || out.some((i) => i.id === w.id) || (known ?? []).includes(w.id)) return;
    // after its neighbour from the catalog, not at the very end (under «Любимое»)
    const before = def.widgets.slice(0, k).reverse().find((x) => out.some((i) => i.id === x.id));
    out.splice(before ? out.findIndex((i) => i.id === before.id) + 1 : 0, 0, { id: w.id });
  });
  return out;
}

const KEY = "hearth.layout.v1";
interface Saved {
  zones: Partial<Record<Zone, Item[]>>;
  /** widget ids the device has seen per zone: a widget removed by hand does not come back as «new» */
  known: Partial<Record<Zone, string[]>>;
}
const load = (): Saved => {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Saved>;
    return { zones: s.zones ?? {}, known: s.known ?? {} };
  } catch {
    return { zones: {}, known: {} };
  }
};

interface LayoutState {
  zones: Record<Zone, Item[]>;
  set(z: Zone, items: Item[]): void;
  reset(z: Zone): void;
  /** every zone at once (lib/looks.ts); `known` = the widgets that existed when it was saved */
  replaceAll(zones: Partial<Record<Zone, Item[]>>, known: Partial<Record<Zone, string[]>>): void;
  patch(z: Zone, id: string, p: Partial<Item>): void;
  setOpt(z: Zone, id: string, key: string, v: string | number | boolean): void;
}

const saved = load();
// the old «Сначала альбомы» switch of the artist page (hearth.ui.v1.artistOrder) becomes its layout
if (!saved.zones.artist) {
  try {
    if (JSON.parse(localStorage.getItem("hearth.ui.v1") ?? "{}").artistOrder === "albums")
      saved.zones.artist = [{ id: "albums" }, { id: "appears" }, { id: "discography" }, { id: "tracks" }];
  } catch {
    /* ignore */
  }
}
const all = (): Record<Zone, Item[]> =>
  Object.fromEntries(ZONES.map((d) => [d.zone, normalise(d.zone, saved.zones[d.zone], saved.known[d.zone])])) as Record<Zone, Item[]>;

export const useLayout = create<LayoutState>((set, get) => {
  const persist = () => {
    try {
      const zones = get().zones;
      const known = knownWidgets();
      localStorage.setItem(KEY, JSON.stringify({ zones, known }));
    } catch {
      /* ignore */
    }
  };
  const put = (z: Zone, items: Item[]) => {
    const min = zoneDef(z).minVisible ?? 0;
    if (items.filter((i) => !i.hidden).length < min) return; // the zone must keep something to show
    set({ zones: { ...get().zones, [z]: items } });
    persist();
  };
  return {
    zones: all(),
    set: put,
    reset(z) {
      put(z, defaults(z));
    },
    replaceAll(zones, known) {
      set({ zones: Object.fromEntries(ZONES.map((d) => [d.zone, normalise(d.zone, zones[d.zone], known[d.zone])])) as Record<Zone, Item[]> });
      persist();
    },
    patch(z, id, p) {
      put(
        z,
        get().zones[z].map((i) => (i.id === id ? { ...i, ...p } : i)),
      );
    },
    setOpt(z, id, key, v) {
      put(
        z,
        get().zones[z].map((i) => (i.id === id ? { ...i, opts: { ...i.opts, [key]: v } } : i)),
      );
    },
  };
});

/** the zone's visible items in order */
export function useZone(z: Zone): Item[] {
  const items = useLayout((s) => s.zones[z]);
  return items.filter((i) => !i.hidden);
}

/** every item of the zone (hidden too) */
export function useZoneAll(z: Zone): Item[] {
  return useLayout((s) => s.zones[z]);
}

/** an option of an item, falling back to the catalog default */
export function opt<T extends string | number | boolean>(z: Zone, item: Item | undefined, key: string): T {
  const v = item?.opts?.[key];
  const o = (item ? widgetDef(z, item.id)?.opts : undefined)?.find((x) => x.key === key);
  // a saved choice that this version no longer has (a removed look of «Поток») = the default
  if (v !== undefined && !(o?.kind === "select" && !o.choices.some(([c]) => c === v))) return v as T;
  return o?.def as T;
}

/** the item's options that mean something now (Opt.when) */
export function liveOpts(z: Zone, item: Item): Opt[] {
  const all = widgetDef(z, item.id)?.opts ?? [];
  const get = (k: string) => opt<string | number | boolean>(z, item, k);
  return all.filter((o) => !o.when || o.when(get, item));
}

/** the first visible library tab: the default one */
export function firstLibraryTab(): string {
  return useLayout.getState().zones.library.find((i) => !i.hidden)?.id ?? "tracks";
}
