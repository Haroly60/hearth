// «Статистика» (SPEC §8, M6): totals for a period, retention / skip rates, listening by day and by hour,
// tops and what you skip. All numbers come from Core (/stats); this page only lays them out.
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { Cover } from "../components/Cover";
import { CORE } from "../lib/api";
import { plural } from "../lib/format";
import { useMenu } from "../components/ContextMenu";
import { useNav } from "../lib/nav";
import { useTrackMap } from "../lib/queries";
import { usePlayer } from "../player/store";
import { useQuickPlay } from "../lib/play";
import { HoverPlay, PLAY_HINT, SectionTitle } from "./common";
import { IPlay } from "../components/icons";

/** ▶ over a row's cover on hover (owner 2026-12-14: «Топ треков» played on click, «Топ альбомов» opened the album,
 * and neither showed which). `onPlay` given: the button itself plays, the rest of the row does its own thing;
 * without it the mark only says the whole row plays. */
function RowCover({ hash, onPlay }: { hash: string | null; onPlay?: () => void }) {
  return (
    <span className="relative shrink-0">
      <Cover hash={hash} size={96} px={40} />
      <span
        role={onPlay ? "button" : undefined}
        title={onPlay ? PLAY_HINT : undefined}
        onClick={
          onPlay &&
          ((e) => {
            e.stopPropagation();
            onPlay();
          })
        }
        className={`absolute inset-0 flex items-center justify-center rounded-[3px] bg-black/55 text-white opacity-0 transition-opacity group-hover:opacity-100 ${
          onPlay ? "hover:bg-black/70" : "pointer-events-none"
        }`}
      >
        <IPlay size={16} />
      </span>
    </span>
  );
}
import { useZone } from "../lib/layout";

interface TopTrack {
  id: string;
  title: string;
  artists: string[];
  cover: string | null;
  ms: number;
  plays: number;
  skip_rate?: number;
}
interface StatsData {
  period: { days: number; start: number; end: number };
  totals: {
    listened_ms: number;
    plays: number;
    tracks: number;
    artists: number;
    streak: number;
    prev_listened_ms: number | null;
  };
  rates: {
    retention: number | null;
    skip: number | null;
    early_skip: number | null;
  };
  hours: number[];
  daily: { day: number; ms: number }[];
  top_tracks: TopTrack[];
  top_artists: {
    name: string;
    ms: number;
    plays: number;
    cover: string | null;
  }[];
  top_albums: {
    id: string;
    title: string;
    artists: string[];
    cover: string | null;
    ms: number;
    plays: number;
  }[];
  top_genres: { name: string; ms: number; plays: number }[];
  most_skipped: TopTrack[];
  affinity_artists: { name: string; score: number }[];
  sources: Record<string, number>;
}

const PERIODS: [number, string][] = [
  [7, "7 дней"],
  [30, "30 дней"],
  [365, "Год"],
  [0, "Всё время"],
];

const SOURCE_NAMES: Record<string, string> = {
  library: "Библиотека",
  album: "Альбомы",
  playlist: "Плейлисты",
  artist: "Исполнители",
  search: "Поиск",
  wave: "Поток",
  radio: "Радио",
  queue: "Очередь",
};

function dur(ms: number) {
  const min = Math.round(ms / 60_000);
  if (ms > 0 && min < 1) return "<1 мин";
  if (min < 60) return `${min} мин`;
  const h = Math.floor(min / 60);
  return min % 60 ? `${h} ч ${min % 60} мин` : `${h} ч`;
}
const pct = (x: number | null) => (x == null ? "—" : `${Math.round(x * 100)}%`);

function Tile({
  label,
  value,
  sub,
}: {
  label: string;
  value: string;
  sub?: React.ReactNode;
}) {
  return (
    <div className="rounded-md bg-surface-2 px-4 py-3">
      <div className="text-xs text-muted">{label}</div>
      <div className="font-display mt-1 text-2xl font-semibold tabular-nums">
        {value}
      </div>
      {sub && <div className="mt-0.5 text-xs text-muted">{sub}</div>}
    </div>
  );
}

function RateTile({
  label,
  value,
  hint,
  good,
}: {
  label: string;
  value: number | null;
  hint: string;
  good: "high" | "low";
}) {
  return (
    <div className="rounded-md bg-surface-2 px-4 py-3" title={hint}>
      <div className="flex items-baseline justify-between">
        <span className="text-xs text-muted">{label}</span>
        <span className="font-display text-xl font-semibold tabular-nums">
          {pct(value)}
        </span>
      </div>
      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-surface-3">
        <div
          className="h-full rounded-full bg-accent"
          style={{ width: `${(value ?? 0) * 100}%` }}
        />
      </div>
      <div className="mt-1.5 text-xs text-muted">
        {hint} ·{" "}
        {good === "high" ? "чем больше, тем лучше" : "чем меньше, тем лучше"}
      </div>
    </div>
  );
}

/** Single-series bar chart with a hover readout. Bars: 4px rounded tops, 2px gaps, recessive baseline. */
function Bars({
  values,
  label,
  tick,
}: {
  values: number[];
  label: (i: number) => string;
  tick: (i: number) => string | null;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...values);
  return (
    <div className="px-6 @max-[700px]:px-4">
      <div className="relative">
        <div
          className="flex h-36 items-end gap-[2px] border-b border-surface-3"
          onMouseLeave={() => setHover(null)}
        >
          {values.map((v, i) => (
            <div
              key={i}
              className="flex h-full min-w-0 flex-1 items-end"
              onMouseEnter={() => setHover(i)}
            >
              <div
                className={`w-full rounded-t-[4px] transition-opacity ${hover === null || hover === i ? "bg-accent" : "bg-accent opacity-40"}`}
                style={{ height: v ? `max(3px, ${(v / max) * 100}%)` : 0 }}
              />
            </div>
          ))}
        </div>
        {hover !== null && (
          <div
            className="pointer-events-none absolute -top-2 z-10 -translate-x-1/2 -translate-y-full whitespace-nowrap rounded-sm bg-surface-3 px-2 py-1 text-xs shadow"
            style={{ left: `${((hover + 0.5) / values.length) * 100}%` }}
          >
            <span className="text-muted">{label(hover)}</span> ·{" "}
            <span className="font-semibold">{dur(values[hover])}</span>
          </div>
        )}
      </div>
      <div className="mt-1 flex gap-[2px] text-xs text-faint">
        {values.map((_, i) => (
          // the last label overflows to the left, not past the edge
          <div
            key={i}
            className={`flex min-w-0 flex-1 overflow-visible whitespace-nowrap ${i === values.length - 1 ? "justify-end" : "justify-center"}`}
          >
            {tick(i) ?? ""}
          </div>
        ))}
      </div>
    </div>
  );
}

function TrackRows({
  items,
  metric,
}: {
  items: TopTrack[];
  metric: (t: TopTrack) => string;
}) {
  const byId = useTrackMap();
  const play = usePlayer((s) => s.playContext);
  const full = items.map((t) => byId.get(t.id)).filter((t) => t !== undefined);
  return (
    <div className="px-4 @max-[700px]:px-2">
      {items.map((t, i) => (
        <button
          key={t.id}
          onClick={() => {
            const k = full.findIndex((f) => f.id === t.id);
            if (k >= 0)
              play(full, k, {
                source: "library",
                id: null,
                name: "Статистика",
              });
          }}
          onContextMenu={(e) => {
            const f = byId.get(t.id);
            if (f) useMenu.getState().show(e, [f]);
          }}
          title={PLAY_HINT}
          className="group flex w-full items-center gap-3 rounded-sm px-2 py-1.5 text-left hover:bg-surface-2"
        >
          <span className="w-5 shrink-0 text-right text-sm tabular-nums text-faint">
            {i + 1}
          </span>
          <RowCover hash={t.cover} />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-medium">
              {t.title}
            </span>
            <span className="block truncate text-xs text-muted">
              {t.artists.join(", ")}
            </span>
          </span>
          <span className="shrink-0 text-xs tabular-nums text-muted">
            {metric(t)}
          </span>
        </button>
      ))}
    </div>
  );
}

export function Stats() {
  const sections = useZone("stats");
  const [days, setDays] = useState(30);
  const go = useNav((s) => s.go);
  const quick = useQuickPlay();
  const tz = -new Date().getTimezoneOffset();
  const { data, error } = useQuery({
    queryKey: ["stats", days, tz],
    queryFn: async (): Promise<StatsData> => {
      const r = await fetch(`${CORE}/stats?days=${days}&tz=${tz}`);
      if (!r.ok)
        throw new Error(
          `/stats: ${r.status} — перезапусти приложение, Core старее интерфейса`,
        );
      return r.json();
    },
  });

  const head = (
    <div className="flex flex-wrap items-end justify-between gap-4 px-6 pt-3 @max-[700px]:px-4">
      <h1 className="font-display text-3xl font-semibold">Статистика</h1>
      <div className="flex rounded-full bg-surface-2 p-0.5">
        {PERIODS.map(([d, l]) => (
          <button
            key={d}
            onClick={() => setDays(d)}
            className={`rounded-full px-3.5 py-1 text-sm transition-colors ${days === d ? "bg-accent font-medium text-accent-fg" : "text-muted hover:text-fg"}`}
          >
            {l}
          </button>
        ))}
      </div>
    </div>
  );
  if (error)
    return (
      <div>
        {head}
        <p className="px-6 pt-8 text-danger">{error.message}</p>
      </div>
    );
  if (!data) return head;
  const t = data.totals;
  if (!t.plays)
    return (
      <div>
        {head}
        <p className="px-6 pt-8 text-muted">
          За этот период прослушиваний нет. Включи что-нибудь — статистика
          соберётся сама, даже без сети.
        </p>
      </div>
    );

  const delta = t.prev_listened_ms
    ? (t.listened_ms - t.prev_listened_ms) / t.prev_listened_ms
    : null;
  const dayFmt = new Intl.DateTimeFormat("ru", {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
  const wdFmt = new Intl.DateTimeFormat("ru", {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
  const sources = Object.entries(data.sources);
  const srcTotal = sources.reduce((a, [, v]) => a + v, 0) || 1;
  const peakHour = data.hours.indexOf(Math.max(...data.hours));

  return (
    <div className="space-y-9 pb-10">
      {head}

      {(() => {
        // sections in the order of Настройки → «Расположение» → «Статистика»; the small ones next to each other
        // go two per row
        const block: Record<string, React.ReactNode> = {
          tiles: (
            <>
              <div className="grid grid-cols-4 gap-3 px-6 @max-[900px]:grid-cols-2 @max-[700px]:px-4">
                <Tile
                  label="Время прослушивания"
                  value={dur(t.listened_ms)}
                  sub={
                    delta == null
                      ? days
                        ? "раньше данных нет"
                        : null
                      : `${delta >= 0 ? "▲" : "▼"} ${Math.abs(Math.round(delta * 100))}% к прошлому периоду`
                  }
                />
                <Tile
                  label="Прослушиваний"
                  value={String(t.plays)}
                  sub={`${t.tracks} ${plural(t.tracks, "трек", "трека", "треков")}`}
                />
                <Tile label="Исполнителей" value={String(t.artists)} />
                <Tile
                  label="Серия"
                  value={`${t.streak} ${plural(t.streak, "день", "дня", "дней")}`}
                  sub="дней подряд с музыкой"
                />
              </div>

              <div className="grid grid-cols-3 gap-3 px-6 @max-[900px]:grid-cols-1 @max-[700px]:px-4">
                <RateTile
                  label="Удержание"
                  value={data.rates.retention}
                  hint="сколько от трека звучит в среднем"
                  good="high"
                />
                <RateTile
                  label="Пропуски"
                  value={data.rates.skip}
                  hint="доля переключённых треков"
                  good="low"
                />
                <RateTile
                  label="Ранние пропуски"
                  value={data.rates.early_skip}
                  hint="переключено раньше 30 с"
                  good="low"
                />
              </div>
            </>
          ),
          days: (
            <>
              {data.daily.length > 1 && (
                <section>
                  <SectionTitle aside="минут в день">По дням</SectionTitle>
                  <Bars
                    values={data.daily.map((d) => d.ms)}
                    label={(i) => wdFmt.format(data.daily[i].day)}
                    tick={(i) => {
                      const n = data.daily.length;
                      const step = n <= 10 ? 1 : n <= 35 ? 7 : 14;
                      return (n - 1 - i) % step === 0
                        ? dayFmt.format(data.daily[i].day)
                        : null;
                    }}
                  />
                </section>
              )}
            </>
          ),
          hours: (
            <>
              <section>
                <SectionTitle aside={`чаще всего в ${peakHour}:00`}>
                  По часам
                </SectionTitle>
                <Bars
                  values={data.hours}
                  label={(i) => `${i}:00–${i + 1}:00`}
                  tick={(i) => (i % 3 === 0 ? String(i) : null)}
                />
              </section>
            </>
          ),
          tops: (
            <>
              {data.top_artists.length > 0 && (
                <section>
                  <SectionTitle>Топ исполнителей</SectionTitle>
                  <div className="grid grid-cols-[repeat(auto-fill,minmax(130px,1fr))] gap-x-4 gap-y-5 px-6 @max-[700px]:px-4">
                    {data.top_artists.slice(0, 8).map((a, i) => (
                      <button
                        key={a.name}
                        onClick={() => go({ page: "artist", name: a.name })}
                        onContextMenu={(e) => useMenu.getState().showArtist(e, a.name)}
                        className="group min-w-0 text-left"
                      >
                        <div className="relative mb-2">
                          <Cover
                            hash={a.cover}
                            size={320}
                            rounded="rounded-full"
                            className="w-full"
                            artist={a.name}
                          />
                          <HoverPlay onPlay={() => quick.artist(a.name)} menu />
                          <span className="font-display absolute left-1 top-1 flex h-7 w-7 items-center justify-center rounded-full bg-bg/80 text-sm font-semibold">
                            {i + 1}
                          </span>
                        </div>
                        <div className="truncate text-sm font-medium group-hover:underline">
                          {a.name}
                        </div>
                        <div className="truncate text-xs text-muted">
                          {dur(a.ms)} · {a.plays}{" "}
                          {plural(a.plays, "раз", "раза", "раз")}
                        </div>
                      </button>
                    ))}
                  </div>
                </section>
              )}

              <div className="grid grid-cols-2 gap-6 @max-[1000px]:grid-cols-1">
                <section>
                  <SectionTitle>Топ треков</SectionTitle>
                  <TrackRows
                    items={data.top_tracks}
                    metric={(x) =>
                      `${x.plays} ${plural(x.plays, "раз", "раза", "раз")} · ${dur(x.ms)}`
                    }
                  />
                </section>
                <section>
                  <SectionTitle>Топ альбомов</SectionTitle>
                  <div className="px-4 @max-[700px]:px-2">
                    {data.top_albums.slice(0, 10).map((a, i) => (
                      <button
                        key={a.id}
                        onClick={() => go({ page: "album", id: a.id })}
                        onContextMenu={(e) =>
                          useMenu.getState().showAlbum(e, a.id, a.title)
                        }
                        title="Открыть альбом"
                        className="group flex w-full items-center gap-3 rounded-sm px-2 py-1.5 text-left hover:bg-surface-2"
                      >
                        <span className="w-5 shrink-0 text-right text-sm tabular-nums text-faint">
                          {i + 1}
                        </span>
                        <RowCover hash={a.cover} onPlay={() => quick.album(a.id, a.title)} />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-medium">
                            {a.title}
                          </span>
                          <span className="block truncate text-xs text-muted">
                            {a.artists.join(", ")}
                          </span>
                        </span>
                        <span className="shrink-0 text-xs tabular-nums text-muted">
                          {dur(a.ms)}
                        </span>
                      </button>
                    ))}
                  </div>
                </section>
              </div>
            </>
          ),
          skips: (
            <>
              {data.most_skipped.length > 0 && (
                <section>
                  <SectionTitle aside="из тех, что играли от 2 раз">
                    Чаще всего пропускаешь
                  </SectionTitle>
                  <TrackRows
                    items={data.most_skipped}
                    metric={(x) =>
                      `пропуск ${pct(x.skip_rate ?? 0)} из ${x.plays}`
                    }
                  />
                </section>
              )}
            </>
          ),
          affinity: (
            <>
              {data.affinity_artists.length > 0 && (
                <div>
                  <SectionTitle aside="старое весит меньше: −50% за 60 дней">
                    Ближе всего сейчас
                  </SectionTitle>
                  <div className="flex flex-wrap gap-2 px-6 @max-[700px]:px-4">
                    {data.affinity_artists.map((a) => (
                      <button
                        key={a.name}
                        onClick={() => go({ page: "artist", name: a.name })}
                        onContextMenu={(e) => useMenu.getState().showArtist(e, a.name)}
                        className="rounded-full bg-surface-2 px-3 py-1 text-sm hover:bg-surface-3"
                      >
                        {a.name}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </>
          ),
          sources: (
            <>
              <div>
                <SectionTitle>Откуда включаешь</SectionTitle>
                <div className="space-y-2 px-6 @max-[700px]:px-4">
                  {sources.map(([k, v]) => (
                    <div key={k} className="flex items-center gap-3 text-sm">
                      <span className="w-28 shrink-0 truncate text-muted">
                        {SOURCE_NAMES[k] ?? k}
                      </span>
                      <div className="h-2 flex-1 overflow-hidden rounded-full bg-surface-2">
                        <div
                          className="h-full rounded-full bg-accent"
                          style={{ width: `${(v / srcTotal) * 100}%` }}
                        />
                      </div>
                      <span className="w-12 shrink-0 text-right text-xs tabular-nums text-muted">
                        {Math.round((v / srcTotal) * 100)}%
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </>
          ),
          genres: (
            <>
              {data.top_genres.length > 0 && (
                <div>
                  <SectionTitle>Жанры</SectionTitle>
                  <div className="flex flex-wrap gap-2 px-6 text-sm text-muted @max-[700px]:px-4">
                    {data.top_genres.map((g) => (
                      <span
                        key={g.name}
                        className="rounded-full border border-surface-3 px-3 py-1"
                      >
                        {g.name} · {dur(g.ms)}
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </>
          ),
        };
        const small = new Set(["skips", "affinity", "sources", "genres"]);
        const out: React.ReactNode[] = [];
        let pack: string[] = [];
        const flush = () => {
          if (pack.length)
            out.push(
              <div
                key={pack.join()}
                className="grid grid-cols-2 items-start gap-6 @max-[1000px]:grid-cols-1"
              >
                {pack.map((id) => (
                  <div key={id} className="min-w-0">
                    {block[id]}
                  </div>
                ))}
              </div>,
            );
          pack = [];
        };
        for (const w of sections) {
          if (small.has(w.id)) {
            pack.push(w.id);
            if (pack.length === 2) flush();
          } else {
            flush();
            out.push(
              <div key={w.id} className="space-y-9">
                {block[w.id]}
              </div>,
            );
          }
        }
        flush();
        return out;
      })()}
    </div>
  );
}
