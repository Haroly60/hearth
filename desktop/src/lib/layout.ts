// Customisable layout (owner 2026-12-06, like noctalia's «Bar → Widget list»): every zone of the app is an
// ordered list of items (widgets) that can be moved, hidden, removed / added back and configured.
// Per device: localStorage only (a laptop and a big monitor want different pages), never synced.
// Editor: Настройки → «Расположение» (components/LayoutEditor.tsx).
import { create } from "zustand";

import { useUI } from "./nav";

export type Zone = "sidebar" | "favorites" | "library" | "home" | "flow" | "player" | "window" | "artist" | "stats";

export interface Item {
  id: string; // a catalog id (one per zone)
  hidden?: boolean;
  /** stands beside the item before it, as the right half of one row (ZoneDef.columns) */
  beside?: boolean;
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
  /** cannot be removed (it can still be hidden): its options matter without it too */
  keep?: boolean;
  /** neither removed nor hidden: the page needs it («Поток» → start + slider) */
  fixed?: boolean;
  /** always the whole width: never half of a row */
  wide?: boolean;
  /** `wide`, but these may stand beside it (a line and a line: neither needs the width) */
  mates?: string[];
  /** a list of its own that belongs to this item: shown among its options, not as another list */
  list?: Zone;
  /** by default beside the widget before it in the catalog */
  beside?: boolean;
}

export interface ZoneDef {
  zone: Zone;
  title: string;
  hint?: string;
  widgets: Widget[];
  /** at least one item stays visible */
  minVisible?: number;
  /** two blocks can stand side by side */
  columns?: boolean;
  /** only options: the items have no order and are always there */
  still?: boolean;
}

const PAIRS_HINT = "Перетащи блок на середину другого, и они встанут рядом.";

// ---------------------------------------------------------------- catalogs (filled by the zones' own modules)

const V: Record<string, string> = {
  row: "Лента (листается вбок)",
  grid: "Сетка в несколько строк",
  list: "Список",
  pages: "Список, листается вбок",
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
/** «Список, листается вбок» only: rows in a column */
const lines: Opt = { key: "lines", label: "Строк в столбце", kind: "number", min: 2, max: 10, step: 1, def: 5, when: (get) => get("view") === "pages" };
/** «Лента» / «Сетка»: the cards */
const size: Opt = {
  key: "size",
  label: "Карточки",
  kind: "select",
  choices: [
    ["small", "Компактные"],
    ["normal", "Обычные"],
    ["big", "Крупные"],
  ],
  def: "normal",
  when: (get) => get("view") === "row" || get("view") === "grid",
};
/** «Лента» / «Сетка»: the second line under a card (artist, date); off — only the name, a lighter row */
const captions: Opt = { key: "captions", label: "Подробности под названием", kind: "toggle", def: true, when: (get) => get("view") === "row" || get("view") === "grid" };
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

/** «Поток»: the panel with the wave's settings is on the page */
const controls = (get: (key: string) => string | number | boolean) => !!get("controls");
const panelOnPicture: Opt["when"] = (get) => picture(get) && controls(get);

export const ZONES: ZoneDef[] = [
  {
    zone: "sidebar",
    title: "Разделы",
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
          { key: "mine", label: "Считать только то, что добавляешь сам", hint: "без дублей и неузнанных треков всей библиотеки", kind: "toggle", def: false },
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
        list: "favorites",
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
            onlyVisibleIn: "favorites", // a filter button hidden in the list under it cannot be the one open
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
    title: "Фильтры «Любимого»",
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
    title: "Вкладки",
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
    hint: PAIRS_HINT,
    columns: true,
    minVisible: 1,
    widgets: [
      { id: "greeting", label: "Приветствие", hint: "можно поставить в одну строку с поиском", initial: true, wide: true, mates: ["search"] },
      { id: "search", label: "Поиск", hint: "строка, найденное открывается под ней", wide: true, mates: ["greeting"] },
      {
        id: "flow",
        label: "Поток",
        hint: "карточка или вся страница «Поток»",
        initial: true,
        opts: [
          view("card", [
            ["card", "Карточка запуска"],
            ["full", "Целиком: картинка и настройки"],
          ]),
          { key: "slider", label: "Ползунок «Знакомое ↔ Новое»", kind: "toggle", def: true, when: (get) => get("view") === "card" },
          // inside the card only (owner 2026-12-21: «так целостнее»)
          { key: "moods", label: "Кнопки настроения", hint: "в карточке: спокойное, энергичное, давно не слушал, случайный трек", kind: "toggle", def: false, when: (get) => get("view") === "card" },
          {
            key: "bg",
            label: "Фон карточки",
            kind: "select",
            choices: [
              ["plain", "Обычный"],
              ["dots", "Точки"],
              ["covers", "Обложка, размытая"],
            ],
            def: "plain",
            when: (get) => get("view") === "card",
          },
        ],
      },
      {
        id: "new-releases",
        label: "Новые релизы",
        hint: "ваших исполнителей",
        initial: true,
        opts: [view("row", pick("row", "grid")), rows(2), size, captions],
      },
      {
        id: "top-artists",
        label: "Топ исполнителей",
        hint: "по времени прослушивания",
        initial: true,
        opts: [
          view("podium", [["podium", "Подиум (тройка лидеров)"], ...pick("rank", "pages", "row", "grid")]),
          // any of them together (owner 2026-12-21)
          { key: "steps", label: "Ступени", kind: "toggle", def: true, when: (get) => get("view") === "podium" },
          { key: "glow", label: "Облако из фото за каждым", kind: "toggle", def: false, when: (get) => get("view") === "podium" },
          { key: "dots", label: "Точки", kind: "toggle", def: false, when: (get) => get("view") === "podium" },

          rows(2), size, captions, lines, count(10, 30),
        ],
      },
      {
        id: "liked-tracks",
        label: "Любимые треки",
        opts: [
          // no «Сколько всего» (owner 2026-12-06): every liked track; a long list opens with «Показать все»
          view("list", pick("list", "pages", "rank", "row", "grid")),
          rows(2), size,
          lines,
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
        id: "recent",
        label: "Недавно играло",
        initial: true,
        opts: [view("tiles", [["tiles", "Плитки (в 2–4 столбца)"], ...pick("pages", "row", "grid", "list")]),
          { key: "plate", label: "Подложка под плитками", kind: "toggle", def: true, when: (get) => get("view") === "tiles" },
          rows(2), size, captions, lines, count(8, 40)],
      },
      {
        id: "added-albums",
        label: "Добавленные альбомы",
        hint: "недавно в библиотеке",
        initial: true,
        opts: [view("row", pick("row", "grid")), rows(2), size, captions, count(30, 60)],
      },
      {
        id: "playlists",
        label: "Плейлисты",
        opts: [view("row", pick("row", "grid", "list")), rows(1), size, captions],
      },
      {
        id: "fav-albums",
        label: "Любимые альбомы",
        hint: "отмеченные сердечком",
        opts: [view("row", pick("row", "grid", "list")), rows(2), size, captions],
      },
      {
        id: "fav-artists",
        label: "Любимые исполнители",
        hint: "отмеченные сердечком",
        opts: [view("row", pick("row", "grid", "list")), rows(2), size, captions],
      },
      {
        id: "top-tracks",
        label: "Топ треков",
        hint: "по прослушиваниям",
        opts: [view("rank", pick("rank", "pages", "list", "row", "grid")), rows(2), size, lines, count(10, 50)],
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
    hint: PAIRS_HINT,
    columns: true,
    minVisible: 1,
    widgets: [
      {
        id: "hero",
        label: "Поток",
        hint: "запуск и ползунок",
        initial: true,
        fixed: true,
        wide: true,
        opts: [
          {
            key: "view",
            label: "Вид",
            kind: "select",
            choices: [
              ["sphere", "Шар"],
              ["wave", "Волна из точек"],
              ["cover", "Обложка из точек"],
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
          {
            key: "height",
            label: "Высота",
            kind: "select",
            choices: [
              ["fill", "До конца экрана"],
              ["peek", "Видно начало следующего блока"],
              ["half", "Половина экрана"],
            ],
            def: "fill",
            group: "Место на странице",
            when: picture,
          },
          {
            key: "panel",
            label: "Настройки «Потока»",
            kind: "select",
            choices: [
              ["right", "Справа снизу"],
              ["left", "Слева снизу"],
              ["center", "В центре под кнопкой"],
            ],
            def: "right",
            group: "Место на странице",
            when: panelOnPicture,
          },
          { key: "panelBg", label: "Фон под ними", kind: "number", min: 0, max: 100, step: 10, def: 80, unit: "%", slider: true, group: "Место на странице", when: panelOnPicture },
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
          { key: "controls", label: "Показывать настройки на странице", hint: "без них остаётся одна картинка с кнопкой", kind: "toggle", def: true },
          { key: "waves", label: "Готовые потоки", hint: "новинки, спокойное, энергичное, случайный трек…", kind: "toggle", def: true, when: controls },
          { key: "slider", label: "Ползунок «Знакомое ↔ Новое»", kind: "toggle", def: true, when: controls },
          { key: "look", label: "«Вид» и «Подробности»", kind: "toggle", def: true, when: controls },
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
        beside: true,
        opts: [count(20, 40)],
      },
    ],
  },
  {
    zone: "player",
    title: "Кнопки справа",
    hint: "Какие показывать и в каком порядке. Скрытая кнопка не отключает саму очередь или текст.",
    widgets: [
      {
        id: "quality",
        label: "Формат и битрейт",
        hint: "видно, когда хватает места",
        initial: true,
      },
      { id: "viz", label: "Визуализатор", initial: true },
      {
        id: "lyrics",
        label: "Текст",
        hint: "караоке на весь экран",
        initial: true,
        keep: true,
        opts: [
          {
            key: "place",
            label: "Обложка и строки",
            kind: "select",
            choices: [
              ["wide", "Во всю ширину"],
              ["center", "Собраны к центру"],
            ],
            def: "wide",
          },
        ],
      },
      { id: "flow", label: "Поток от трека", initial: true },
      { id: "volume", label: "Громкость", initial: true },
      {
        id: "queue",
        label: "Очередь",
        initial: true,
        keep: true,
        opts: [
          {
            key: "side",
            label: "Открывается",
            kind: "select",
            choices: [
              ["left", "Слева"],
              ["right", "Справа"],
            ],
            def: "left",
          },
        ],
      },
    ],
  },
  {
    zone: "window",
    title: "Слева и в центре",
    still: true,
    widgets: [
      {
        id: "track",
        label: "Трек в плеере",
        hint: "обложка и «+ в библиотеку»",
        initial: true,
        fixed: true,
        opts: [
          {
            key: "cover",
            label: "Клик по обложке",
            kind: "select",
            choices: [
              ["last", "Что было открыто последним"],
              ["viz", "Визуализатор"],
              ["lyrics", "Текст"],
            ],
            def: "last",
          },
          {
            key: "add",
            label: "«+ в библиотеку»",
            kind: "select",
            choices: [
              ["under", "Под названием"],
              ["beside", "Справа от сердечка"],
            ],
            def: "under",
          },
        ],
      },
      {
        id: "seek",
        label: "Полоса перемотки",
        hint: "уже полоса — больше места по бокам",
        initial: true,
        fixed: true,
        opts: [{ key: "width", label: "Ширина", kind: "number", min: 30, max: 60, step: 2, def: 50, unit: "%", slider: true }],
      },
    ],
  },
  {
    zone: "artist",
    title: "Страница исполнителя",
    hint: "Кнопка «Сначала треки / альбомы» на странице двигает «Треки» в начало или в конец.",
    minVisible: 1,
    widgets: [
      {
        id: "about",
        label: "Шапка",
        hint: "имя, фото, описание и фон с Genius",
        initial: true,
        fixed: true,
        opts: [
          {
            key: "bio",
            label: "Описание с Genius",
            hint: "под фото, раскрывается на том же месте",
            kind: "select",
            choices: [
              ["preview", "Свёрнуто, первые две строки"],
              ["title", "Свёрнуто, только «Об исполнителе»"],
              ["off", "Нет"],
            ],
            def: "preview",
          },
          {
            key: "bg",
            label: "Фон шапки",
            kind: "select",
            choices: [
              ["off", "Нет"],
              ["sharp", "Картинка с Genius"],
              ["blur", "Картинка с Genius, размытая"],
            ],
            def: "off",
          },
        ],
      },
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
      {
        id: "soundcloud",
        label: "Только на SoundCloud",
        hint: "сливы, демо, фристайлы — чего нет в Deezer",
        initial: true,
      },
      {
        id: "youtube",
        label: "На YouTube",
        hint: "только у авторов с YouTube: другие песни с их канала",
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

/** The editor's panels, in the order a new user meets the parts of the app (owner 2026-12-07): the page that opens
 * first, the player under it, the sidebar, then the pages behind it. Everything of one part is one panel. */
export const PANELS: { title: string; hint?: string; zones: Zone[] }[] = [
  { title: "Главная", zones: ["home"] },
  { title: "Плеер", hint: "Нижняя панель и то, что из неё открывается.", zones: ["window", "player"] },
  { title: "Боковая панель", zones: ["sidebar", "favorites"] },
  { title: "Поток", zones: ["flow"] },
  { title: "Библиотека", zones: ["library"] },
  { title: "Страница исполнителя", zones: ["artist"] },
  { title: "Статистика", zones: ["stats"] },
];

export const zoneDef = (z: Zone) => ZONES.find((d) => d.zone === z)!;
const widgetDef = (z: Zone, id: string) => zoneDef(z).widgets.find((w) => w.id === id);

/** a mark among the known widgets: saved by a version that has pairs, so «not beside» is the user's own choice */
const PAIRS = "#pairs";
export const knownWidgets = () =>
  Object.fromEntries(ZONES.map((d) => [d.zone, [...d.widgets.map((w) => w.id), ...(d.columns ? [PAIRS] : [])]])) as Record<Zone, string[]>;

// ---------------------------------------------------------------- rows: one block, or two side by side

/** may these two share a row */
const pairs = (z: Zone, a: string, b: string): boolean =>
  !!zoneDef(z).columns && ((!widgetDef(z, a)?.wide && !widgetDef(z, b)?.wide) || !!widgetDef(z, a)?.mates?.includes(b));

/** the zone's items by rows. Over ALL items: a hidden one keeps its place beside its neighbour */
export function rowsOf(z: Zone, items: Item[]): Item[][] {
  const out: Item[][] = [];
  for (const i of items) {
    const last = out[out.length - 1];
    if (i.beside && last?.length === 1 && pairs(z, last[0].id, i.id)) last.push(i);
    else out.push([i]);
  }
  return out;
}

const fromRows = (rows: Item[][]): Item[] =>
  rows.flatMap((r) => r.map(({ beside: _, ...i }, k): Item => (k ? { ...i, beside: true } : i)));

export function removeItem(z: Zone, items: Item[], id: string): Item[] {
  return fromRows(rowsOf(z, items).map((r) => r.filter((i) => i.id !== id)));
}

/** where a dragged item lands: a row of its own before row `at`, beside a lone one, or in the place of another */
export type Drop = { to: "row"; at: number } | { to: "beside"; id: string; side: 0 | 1 } | { to: "swap"; id: string };

export function moveItem(z: Zone, items: Item[], id: string, d: Drop): Item[] {
  const rows = rowsOf(z, items);
  const it = items.find((i) => i.id === id);
  if (!it || (d.to !== "row" && d.id === id)) return items;
  if (d.to === "swap") {
    const other = items.find((i) => i.id === d.id);
    return other ? fromRows(rows.map((r) => r.map((i) => (i.id === id ? other : i.id === d.id ? it : i)))) : items;
  }
  const rest = rows.map((r) => r.filter((i) => i.id !== id)); // an emptied row stays for now: `at` counts it
  if (d.to === "row") rest.splice(d.at, 0, [it]);
  else rest.find((r) => r.some((i) => i.id === d.id))?.splice(d.side, 0, it);
  return fromRows(rest);
}

type Box = { left: number; right: number; top: number; bottom: number };
/** The pointer over the editor's rows → a drop. The edges of a block = a row above / below it, its middle = beside it
 * (left or right half); a pair is full, so its blocks change places with the dragged one. null = nothing changes. */
export function dropAt(z: Zone, rows: { id: string; box: Box }[][], id: string, x: number, y: number): Drop | null {
  const own = (at: number): Drop | null => {
    const from = rows.findIndex((r) => r.some((c) => c.id === id));
    return rows[from]?.length === 1 && (at === from || at === from + 1) ? null : { to: "row", at };
  };
  const at = rows.findIndex((r) => y < Math.max(...r.map((c) => c.box.bottom)));
  if (at < 0) return own(rows.length);
  const row = rows[at];
  const top = Math.min(...row.map((c) => c.box.top));
  const share = (y - top) / (Math.max(...row.map((c) => c.box.bottom)) - top);
  if (share < 0) return own(at);
  const cell = row.find((c) => x < c.box.right) ?? row[row.length - 1];
  if (row.length === 1 && cell.id !== id && !pairs(z, id, cell.id)) return own(share < 0.5 ? at : at + 1);
  if (share < 0.25) return own(at);
  if (share > 0.75) return own(at + 1);
  if (cell.id === id) return null;
  if (row.length === 2) {
    const other = row.find((c) => c !== cell)!.id;
    return other === id || pairs(z, id, other) ? { to: "swap", id: cell.id } : own(share < 0.5 ? at : at + 1);
  }
  return { to: "beside", id: cell.id, side: x < (cell.box.left + cell.box.right) / 2 ? 0 : 1 };
}

const defaults = (z: Zone): Item[] =>
  zoneDef(z)
    .widgets.filter((w) => w.initial)
    .map((w) => (w.beside ? { id: w.id, beside: true } : { id: w.id }));

/** saved items of the zone that still exist + widgets that are new in this version and on by default */
function normalise(z: Zone, saved: Item[] | undefined, known: string[] | undefined): Item[] {
  if (!saved) return defaults(z);
  const def = zoneDef(z);
  const rows = rowsOf(z, saved).map((r) => r.filter((i) => def.widgets.some((w) => w.id === i.id)));
  const has = (id: string) => rows.some((r) => r.some((i) => i.id === id));
  def.widgets.forEach((w, k) => {
    const seen = (known ?? []).includes(w.id);
    if (!w.initial || has(w.id) || (seen && !w.keep)) return;
    // after its neighbour from the catalog, not at the very end (under «Любимое»)
    const before = def.widgets.slice(0, k).reverse().find((x) => has(x.id));
    rows.splice(before ? rows.findIndex((r) => r.some((i) => i.id === before.id)) + 1 : 0, 0, [seen ? { id: w.id, hidden: true } : { id: w.id }]); // removed when it could be: hidden now
  });
  const out = fromRows(rows);
  // saved before there were pairs: the default ones, where the two still follow each other
  if (def.columns && !known?.includes(PAIRS))
    def.widgets.forEach((w, k) => {
      const i = out.findIndex((x) => x.id === w.id);
      if (w.beside && i > 0 && out[i - 1].id === def.widgets[k - 1]?.id) out[i] = { ...out[i], beside: true };
    });
  return out;
}

/** 2026-12-07: «Очередь» and «Текст» were two items each, the button (`player`) and its options (`window`); now one */
function oneItem(zones: Partial<Record<Zone, Item[]>>): Partial<Record<Zone, Item[]>> {
  const old = (zones.window ?? []).filter((i) => (i.id === "queue" || i.id === "lyrics") && i.opts);
  if (!old.length) return zones;
  const player = [...(zones.player ?? defaults("player"))];
  for (const { id, opts } of old) {
    const k = player.findIndex((i) => i.id === id);
    if (k < 0) player.push({ id, hidden: true, opts });
    else player[k] = { ...player[k], opts: { ...opts, ...player[k].opts } };
  }
  return { ...zones, player };
}

/** every zone as it will be shown: what is missing from `zones` = the default of the zone */
export const allZones = (zones: Partial<Record<Zone, Item[]>>, known: Partial<Record<Zone, string[]>>): Record<Zone, Item[]> => {
  const z = oneItem(zones);
  return Object.fromEntries(ZONES.map((d) => [d.zone, normalise(d.zone, z[d.zone], known[d.zone])])) as Record<Zone, Item[]>;
};

const KEY = "hearth.layout.v1";
interface Saved {
  zones: Partial<Record<Zone, Item[]>>;
  /** widget ids the device has seen per zone: a widget removed by hand does not come back as «new» */
  known: Partial<Record<Zone, string[]>>;
}
const load = (): Saved => {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Saved>;
    return { zones: oneItem(s.zones ?? {}), known: s.known ?? {} };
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
    replaceAll(old, known) {
      set({ zones: allZones(old, known) });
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

/** the visible items by rows: one or two side by side */
export function useZoneRows(z: Zone): Item[][] {
  const items = useLayout((s) => s.zones[z]);
  return rowsOf(z, items)
    .map((r) => r.filter((i) => !i.hidden))
    .filter((r) => r.length > 0);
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

/** one option of one item, live */
export function useOpt<T extends string | number | boolean>(z: Zone, id: string, key: string): T {
  return useLayout((s) => opt<T>(z, s.zones[z].find((i) => i.id === id), key));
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

/** the queue is open at the right edge: the window's buttons are over it then */
export function useQueueRight(): boolean {
  const right = useOpt<string>("player", "queue", "side") === "right";
  return useUI((s) => s.queueOpen) && right;
}
