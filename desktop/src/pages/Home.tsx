// Home: widgets from Настройки → «Расположение» (owner 2026-12-06), each in its own view (lib/layout.ts).
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { DzCard, kindOf } from "./DzAlbum";

import { showPlaylist, showWave, useMenu } from "../components/ContextMenu";
import { Cover } from "../components/Cover";
import { IPause, IPlay, IWave } from "../components/icons";
import { useFlow, waveBy } from "../lib/flow";
import { plural } from "../lib/format";
import { api, CORE, type Track } from "../lib/api";
import { useListen } from "../lib/listen";
import { useNav } from "../lib/nav";
import { useAlbums, useFavorites, usePlaylists, useTrackStats, useTracks } from "../lib/queries";
import { type Item, opt, useZoneRows } from "../lib/layout";
import { type CardSize, Shelf, type ShelfItem, type ShelfView } from "../components/Shelf";
import { FlowDots } from "../components/flow/FlowDots";
import { ZoneRows } from "../components/ZoneRows";
import { usePlayer } from "../player/store";
import { useQuickPlay } from "../lib/play";
import { HoverPlay, SectionTitle } from "./common";
import { playShared } from "./Shared";
import { Discoveries, FlowCard, FlowHero } from "./Flow";
import { HomeSearch } from "./Search";

interface RecentItem {
  kind: "album" | "playlist" | "track" | "dzalbum" | "shared";
  id: string;
  title: string;
  subtitle: string;
  cover: string | null;
  /** dzalbum: a SoundCloud set */
  sc?: boolean;
  artists?: string[];
  /** a track's album */
  album_id?: string | null;
  /** a «Поток» track not in the library: its row (not in useTracks) */
  track?: Track | null;
}
interface TopArtist {
  name: string;
  listened_ms: number;
  plays: number;
  cover: string | null;
}

const fetchHome = async (recentN = 12, topN = 3): Promise<{ recent: RecentItem[]; top_artists: TopArtist[]; top_period: string }> =>
  (await fetch(`${CORE}/stats/home?recent_n=${recentN}&top_n=${topN}`)).json();

function hours(ms: number) {
  const h = ms / 3_600_000;
  if (h >= 10) return `${Math.round(h)} ч`;
  if (h >= 1) return `${h.toFixed(1).replace(".", ",")} ч`;
  return `${Math.max(1, Math.round(ms / 60_000))} мин`;
}

function greeting() {
  const h = new Date().getHours();
  return h < 5 ? "Доброй ночи" : h < 12 ? "Доброе утро" : h < 18 ? "Добрый день" : "Добрый вечер";
}

function useAlbumTracks() {
  const { data: tracks } = useTracks();
  return useMemo(() => {
    const m = new Map<string, Track[]>();
    for (const t of tracks ?? []) {
      if (!t.album_id) continue;
      if (!m.has(t.album_id)) m.set(t.album_id, []);
      m.get(t.album_id)!.push(t);
    }
    for (const l of m.values()) l.sort((a, b) => (a.disc_no ?? 1) - (b.disc_no ?? 1) || (a.track_no ?? 0) - (b.track_no ?? 0));
    return m;
  }, [tracks]);
}

/** what a «Недавно играло» item does: open (a track → its album) / play */
function useRecentActions() {
  const go = useNav((s) => s.go);
  const byAlbum = useAlbumTracks();
  const { data: tracks } = useTracks();
  const playContext = usePlayer((s) => s.playContext);
  // a click opens (a track → its album); playing is the ▶ button or a double click
  const open = (it: RecentItem) => {
    if (it.kind === "album") go({ page: "album", id: it.id });
    else if (it.kind === "dzalbum") go({ page: "dzalbum", id: Number(it.id), title: it.title, sc: it.sc });
    else if (it.kind === "playlist") go({ page: "playlist", id: it.id });
    else if (it.kind === "shared") go({ page: "shared", id: Number(it.id) });
    else {
      const t = tracks?.find((x) => x.id === it.id);
      const album = t?.album_id ?? it.album_id; // the library may still be loading right after start
      if (album) go({ page: "album", id: album });
      else if (t?.artists[0] ?? it.artists?.[0]) go({ page: "artist", name: (t?.artists[0] ?? it.artists?.[0])! });
    }
  };
  const play = async (it: RecentItem) => {
    if (it.kind === "album") playContext(byAlbum.get(it.id) ?? [], null, { source: "album", id: it.id, name: it.title });
    else if (it.kind === "dzalbum") {
      const now = () => [usePlayer.getState().context, useFlow.getState().since, useListen.getState().askedAt];
      const was = now();
      const a = await (it.sc ? api.scAlbum(Number(it.id)) : api.dzAlbum(Number(it.id)));
      if (now().some((x, k) => x !== was[k])) return; // something else was turned on meanwhile
      useListen.getState().start(a, 0);
      go({ page: "dzalbum", id: a.deezer_id, title: a.title, sc: it.sc });
    }
    else if (it.kind === "shared") {
      go({ page: "shared", id: Number(it.id) });
      await playShared(Number(it.id));
    } else if (it.kind === "playlist") {
      const p = await api.playlist(it.id);
      playContext(p.items, null, { source: "playlist", id: it.id, name: p.name });
    } else {
      const t = tracks?.find((x) => x.id === it.id) ?? it.track;
      if (t) playContext([t], 0, { source: "library", id: null, name: t.title });
    }
  };
  const menu = (e: React.MouseEvent, it: RecentItem) => {
    // right click (owner 2026-12-05): a library album / track gets its menu (play, delete…)
    if (it.kind === "album") useMenu.getState().showAlbum(e, it.id, it.title);
    else if (it.kind === "playlist") showPlaylist(e, { id: it.id, name: it.title });
    else if (it.kind === "track") {
      const t = tracks?.find((x) => x.id === it.id) ?? it.track;
      if (t) useMenu.getState().show(e, [t]);
    }
  };
  const label = (it: RecentItem) =>
    it.kind === "album" ? "Альбом · " : it.kind === "dzalbum" ? "Не в библиотеке · " : it.kind === "playlist" || it.kind === "shared" ? "" : it.track?.preview ? "Из «Потока» · " : "Трек · ";
  return { open, play, menu, label, tracks, go };
}

const TILE_MIN = 250;
/** As many columns as fit, but such that the last row is full (12 tiles: 6, 4, 3…), if that does not stretch them twice. */
export function tileColumns(width: number, n: number): number {
  const fit = Math.max(1, Math.floor((width + 8) / (TILE_MIN + 8)));
  for (let c = fit; c * 2 >= fit; c--) if (n % c === 0) return c;
  return fit;
}

function Recent({ items, plain }: { items: RecentItem[]; /** no plate under each tile: lighter (owner 2026-12-21) */ plain?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(e.contentRect.width)); // without the padding
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const { open, play, menu, label, tracks, go } = useRecentActions();
  const artistLinks = (it: RecentItem) => {
    const names =
      it.kind === "track"
        ? (tracks?.find((x) => x.id === it.id)?.artists ?? it.artists ?? [])
        : it.kind === "album" || it.kind === "dzalbum"
          ? it.subtitle.split(", ").filter(Boolean)
          : [];
    if (!names.length) return it.subtitle;
    return names.map((a, k) => (
      <span key={a}>
        {k > 0 && ", "}
        <span
          className="hover:text-fg hover:underline"
          onClick={(e) => {
            e.stopPropagation();
            go({ page: "artist", name: a });
          }}
        >
          {a}
        </span>
      </span>
    ));
  };
  return (
    <div ref={ref} data-recent-tiles className="grid gap-2 px-6 @max-[700px]:px-4" style={{ gridTemplateColumns: `repeat(${tileColumns(width || 1000, items.length)}, minmax(0, 1fr))` }}>
      {items.map((it) => (
        <div
          key={`${it.kind}:${it.id}`}
          // a track plays with one click (owner 2026-12-05); an album / playlist opens, ▶ plays it
          onClick={() => void (it.kind === "track" ? play(it) : open(it))}
          onDoubleClick={() => it.kind !== "track" && void play(it)}
          onContextMenu={(e) => menu(e, it)}
          className={`group flex h-14 cursor-pointer items-center gap-3 overflow-hidden rounded-[4px] pr-3 ${plain ? "hover:bg-surface-2" : "bg-surface-2 hover:bg-surface-3"}`}
        >
          <Cover hash={it.cover} size={128} px={56} rounded="" />
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-medium">
              <span
                className="hover:underline"
                title={it.kind === "track" ? "К альбому" : undefined}
                onClick={(e) => {
                  e.stopPropagation();
                  open(it);
                }}
              >
                {it.title}
              </span>
            </div>
            <div className="truncate text-xs text-muted">
              {label(it)}
              {artistLinks(it)}
            </div>
          </div>
          <button
            onClick={(e) => {
              e.stopPropagation();
              play(it);
            }}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-accent text-accent-fg opacity-0 transition-opacity group-hover:opacity-100"
            title="Играть"
          >
            <IPlay size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}

interface PodiumLook {
  steps: boolean;
  glow: boolean;
  backdrop: boolean;
  dots: boolean;
}
/** The top three; the looks go together (owner 2026-12-21): «Ступени» — the blocks of a podium; «Облако из фото» —
 * each one's photo blurred behind them; «Фото лидера фоном» — the leader's photo, faint and blurred, under the whole
 * podium; «Точки» — the «Поток» dot field, clear round the leader. Without blocks the leader stands higher. */
function Podium({ artists, look }: { artists: TopArtist[]; look: PodiumLook }) {
  const go = useNav((s) => s.go);
  const playing = usePlayer((s) => s.playing);
  const box = useRef<HTMLDivElement>(null);
  const [boxW, setBoxW] = useState(0);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setBoxW(e.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // visual order: #2, #1, #3
  const slots = [artists[1], artists[0], artists[2]].map((a, i) => ({ a, rank: [2, 1, 3][i] }));
  const quick = useQuickPlay();
  const step = { 1: "h-14", 2: "h-10", 3: "h-7" } as Record<number, string>;
  const size = { 1: "w-40 @max-[700px]:w-28", 2: "w-32 @max-[700px]:w-24", 3: "w-28 @max-[700px]:w-20" } as Record<number, string>;
  const lift = { 1: "pb-12", 2: "pb-4", 3: "pb-0" } as Record<number, string>;
  const airy = !look.steps || look.backdrop || look.dots;
  const lead = artists[0];
  return (
    <div ref={box} className={`relative isolate flex items-end justify-center gap-3 px-6 @max-[700px]:gap-2 @max-[700px]:px-4 ${airy ? "pt-8" : ""} ${!look.steps ? "pb-6" : ""}`}>
      {look.backdrop && lead && (
        // its own layer, faded at all four edges: no cut line where the page goes on
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 -z-20 overflow-hidden"
          style={{ maskImage: "radial-gradient(closest-side, black 35%, transparent)" }}
        >
          <div className="absolute left-1/2 top-1/2 w-full -translate-x-1/2 -translate-y-1/2 opacity-30 blur-2xl saturate-125">
            <Cover hash={lead.cover} size={320} rounded="" className="w-full" artist={lead.name} />
          </div>
        </div>
      )}
      {look.dots && (
        <div aria-hidden className="pointer-events-none absolute inset-0 -z-10">
          <FlowDots playing={playing} sphereX={boxW / 2} sphereD={Math.min(boxW * 0.3, 420)} react={{ bass: 0.6, high: 0.6 }} edge={40} alpha={0.55} />
        </div>
      )}
      {slots.map(({ a, rank }) =>
        a ? (
          <button
            key={rank}
            onClick={() => go({ page: "artist", name: a.name })}
            onContextMenu={(e) => useMenu.getState().showArtist(e, a.name)}
            className={`group flex min-w-0 flex-1 basis-0 flex-col items-center text-center ${look.steps ? "" : lift[rank]}`}
            title={`${a.name}: ${hours(a.listened_ms)}, ${a.plays} прослушиваний`}
          >
            <div className={`${size[rank]} relative mb-3 max-w-full`}>
              {look.glow && (
                <div aria-hidden className="pointer-events-none absolute left-1/2 top-1/2 -z-10 w-[210%] -translate-x-1/2 -translate-y-1/2 opacity-45 blur-3xl saturate-150">
                  <Cover hash={a.cover} size={96} rounded="rounded-full" className="w-full" artist={a.name} />
                </div>
              )}
              <Cover hash={a.cover} size={320} rounded="rounded-full" className="w-full" artist={a.name} />
              <HoverPlay onPlay={() => quick.artist(a.name)} small={rank !== 1} menu />
            </div>
            {!look.steps && <div className={`font-display mb-0.5 text-sm font-semibold ${rank === 1 ? "text-accent" : "text-muted"}`}>{rank}</div>}
            <div className="w-full truncate px-1 text-sm font-semibold group-hover:underline">{a.name}</div>
            <div className={`text-xs tnum text-muted ${look.steps ? "mb-2" : ""}`}>{hours(a.listened_ms)}</div>
            {look.steps && (
              <div
                className={`${step[rank]} flex w-full items-start justify-center rounded-t-[3px] pt-1 ${
                  rank === 1 ? "bg-accent text-accent-fg" : look.backdrop || look.dots ? "bg-surface-3/80 text-fg backdrop-blur" : "bg-surface-3 text-fg"
                }`}
              >
                <span className="font-display text-base font-semibold">{rank}</span>
              </div>
            )}
          </button>
        ) : (
          <div key={rank} className="flex-1 basis-0" />
        ),
      )}
    </div>
  );
}

/** places 4–10 under the podium: small, in one centred line (owner 2026-12-21: the empty sides of the podium get a
 * quiet continuation instead of a second row of big covers) */
function PodiumRest({ artists }: { artists: TopArtist[] }) {
  const go = useNav((s) => s.go);
  return (
    <div data-podium-rest className="mt-5 flex flex-wrap justify-center gap-x-6 gap-y-3 px-6 @max-[700px]:px-4">
      {artists.map((a, i) => (
        <button
          key={a.name}
          onClick={() => go({ page: "artist", name: a.name })}
          onContextMenu={(e) => useMenu.getState().showArtist(e, a.name)}
          title={`${a.name}: ${hours(a.listened_ms)}`}
          className="group flex items-center gap-2 rounded-full py-1 pl-1 pr-3 hover:bg-surface-2"
        >
          <span className="font-display w-4 text-right text-xs font-semibold text-muted">{i + 4}</span>
          <Cover hash={a.cover} size={96} px={32} rounded="rounded-full" artist={a.name} />
          <span className="max-w-32 truncate text-sm group-hover:underline">{a.name}</span>
        </button>
      ))}
    </div>
  );
}

/** New releases of the artists you listen to (Core checks every 6 h, ~1 Deezer request per artist). */
/** «Поток новинок» (owner 2026-12-05): the first tile of «Новые релизы» — all of them as one endless wave,
 * no two tracks of a release in a row. Not downloaded tracks come through the «Поток» cache. */
function NewWaveTile({ releases, covers }: { releases: number; covers: (string | null)[] }) {
  const loading = useFlow((s) => s.loading);
  const on = usePlayer((s) => s.context?.source === "wave" && s.context.id === "new");
  const playing = usePlayer((s) => s.playing);
  return (
    <div>
      <button
        disabled={loading}
        onClick={() => (on ? usePlayer.getState().toggle() : void waveBy({ kind: "new", name: "новинки" }))}
        onContextMenu={(e) => showWave(e, { kind: "new", name: "новинки" }, "Поток новинок")}
        className="group relative mb-2 block aspect-square w-full overflow-hidden rounded-[4px] bg-surface-2 text-left"
        title="Все новинки ваших исполнителей вперемешку, без двух треков одного релиза подряд · правый клик: в конец очереди"
      >
        {/* the newest covers, blurred under the accent: «these releases, mixed» */}
        <div className="absolute inset-0 grid grid-cols-2 opacity-60 blur-[2px] saturate-150">
          {covers.map((c, i) => (c ? <img key={i} src={c} alt="" className="h-full w-full object-cover" /> : <div key={i} />))}
        </div>
        <div className="absolute inset-0 bg-gradient-to-t from-accent/90 via-accent/45 to-transparent" />
        <span className="absolute left-3 top-3 flex h-10 w-10 items-center justify-center rounded-full bg-accent text-accent-fg shadow transition group-hover:scale-110">
          {on && playing ? <IPause size={18} /> : loading ? <IWave size={18} className="animate-pulse" /> : <IWave size={18} />}
        </span>
        <span className="absolute bottom-3 left-3 right-3 text-sm font-semibold leading-tight text-accent-fg">Поток новинок</span>
      </button>
      <div className="truncate text-sm font-medium">Свежие релизы</div>
      <div className="card-sub truncate text-xs text-muted">
        {releases} {plural(releases, "релиз", "релиза", "релизов")} {on ? " · играет" : ""}
      </div>
    </div>
  );
}

function NewReleases({ view, rows, size, bare }: { view: ShelfView; rows: number; size: CardSize; bare: boolean }) {
  const { data } = useQuery({ queryKey: ["new-releases"], queryFn: api.newReleases, staleTime: 600_000, refetchInterval: (q) => (q.state.data?.updating ? 5000 : q.state.data?.failed ? 300_000 : 1_800_000) });
  const items = data?.items ?? [];
  if (!items.length) return null;
  return (
    <Shelf
      title="Новые релизы"
      aside="ваши исполнители · за 2 месяца · нет в библиотеке"
      view={view}
      rows={rows} size={size} bare={bare}
      lead={<NewWaveTile releases={items.length} covers={items.slice(0, 4).map((a) => a.cover_small ?? a.cover)} />}
      items={items.map((a) => ({
        key: String(a.deezer_id),
        cover: null,
        title: a.title,
        onClick: () => {},
        card: <DzCard a={{ ...a, new: false }} sub={[a.artist, a.release_date?.split("-").reverse().slice(0, 2).join("."), kindOf(a)].filter(Boolean).join(" · ")} />,
      }))}
    />
  );
}

const MOODS = ["calm", "energetic", "forgotten", "random"];

const plays = (n: number) => `${n} ${plural(n, "раз", "раза", "раз")}`;

export function Home() {
  const rows = useZoneRows("home");
  const widgets = rows.flat();
  const o = <T extends string | number | boolean>(id: string, key: string) => opt<T>("home", widgets.find((w) => w.id === id), key);
  const has = (id: string) => widgets.some((w) => w.id === id);
  const recentN = has("recent") ? o<number>("recent", "count") : 8;
  const podium = o<string>("top-artists", "view") === "podium";
  const topN = has("top-artists") && (!podium || o<boolean>("top-artists", "rest")) ? (podium ? 10 : o<number>("top-artists", "count")) : 3;
  const { data: home } = useQuery({
    queryKey: ["home", recentN, topN],
    queryFn: () => fetchHome(recentN, topN),
    refetchInterval: 60_000,
    placeholderData: (prev) => prev,
  });
  const { data: albums } = useAlbums();
  const { data: tracks } = useTracks();
  const { data: playlists } = usePlaylists();
  const { data: favs } = useFavorites();
  const { data: stats } = useTrackStats();
  const { data: jobs } = useQuery({ queryKey: ["jobs"], queryFn: api.jobs, refetchInterval: 3000 });
  const go = useNav((s) => s.go);
  const playContext = usePlayer((s) => s.playContext);
  const quick = useQuickPlay();
  const byAlbum = useAlbumTracks();
  const recentAct = useRecentActions();

  const added = useMemo(() => {
    const at = new Map<string, number>();
    for (const t of tracks ?? []) if (t.album_id) at.set(t.album_id, Math.max(at.get(t.album_id) ?? 0, t.added_at));
    return (albums ?? [])
      .filter((a) => !a.absorbed_into) // a single that is also on an album: the album stands for it
      .sort((a, b) => (at.get(b.id) ?? 0) - (at.get(a.id) ?? 0));
  }, [albums, tracks]);
  const playsOf = useMemo(() => new Map((stats ?? []).map((x) => [x.id, x.plays])), [stats]);

  const running = (jobs ?? []).find((j) => j.status === "running");
  const empty = tracks && tracks.length === 0;
  const recent = home?.recent ?? [];
  const top = home?.top_artists ?? [];

  const trackItems = (list: Track[], name: string, metric?: (t: Track) => string): ShelfItem[] =>
    list.map((t, i) => ({
      key: t.id,
      cover: t.cover,
      title: t.title,
      sub: t.artists.join(", "),
      metric: metric?.(t),
      onClick: () => (t.album_id ? go({ page: "album", id: t.album_id }) : t.artists[0] && go({ page: "artist", name: t.artists[0] })),
      onPlay: () => playContext(list, i, { source: "library", id: null, name }),
      onMenu: (e) => useMenu.getState().show(e, [t]),
    }));
  const albumItem = (a: { id: string; title: string; cover: string | null; artists: string[]; year?: number | null }): ShelfItem => ({
    key: a.id,
    cover: a.cover,
    title: a.title,
    sub: [a.year, a.artists.join(", ")].filter(Boolean).join(" · "),
    onClick: () => go({ page: "album", id: a.id }),
    onPlay: () => playContext(byAlbum.get(a.id) ?? [], null, { source: "album", id: a.id, name: a.title }),
    onMenu: (e) => useMenu.getState().showAlbum(e, a.id, a.title),
  });

  const widget = (w: Item) => {
    const view = o<string>(w.id, "view") as ShelfView;
    const rows = o<number>(w.id, "rows");
    const count = o<number>(w.id, "count");
    const size = o<string>(w.id, "size") as CardSize;
    const bare = o<boolean>(w.id, "captions") === false;
    const lines = o<number>(w.id, "lines");
    switch (w.id) {
      case "greeting":
        return (
          <h1 key={w.id} className="font-display px-6 pb-5 pt-3 text-3xl font-semibold @max-[700px]:px-4 @max-[700px]:text-2xl">
            {greeting()}
          </h1>
        );
      case "search":
        return <HomeSearch key={w.id} />;
      case "flow":
        return (
          <div key={w.id} className="mb-10">
            {o<string>(w.id, "view") === "full" ? (
              <FlowHero />
            ) : (
              <FlowCard
                slider={o<boolean>(w.id, "slider")}
                bg={o<"plain" | "dots" | "covers">(w.id, "bg")}
                covers={recent.map((r) => r.cover).filter(Boolean).slice(0, 8) as string[]}
                moods={o<boolean>(w.id, "moods") ? MOODS : undefined}
              />
            )}
          </div>
        );
      case "new-releases":
        return <NewReleases key={w.id} view={view} rows={rows} size={size} bare={bare} />;
      case "top-artists":
        if (!top.length) return null;
        if (o<string>(w.id, "view") === "podium")
          return (
            <section key={w.id} className="mb-10">
              <SectionTitle aside={`по времени прослушивания · ${home?.top_period}`}>Топ исполнителей</SectionTitle>
              <Podium
                artists={top}
                look={{ steps: o<boolean>(w.id, "steps"), glow: o<boolean>(w.id, "glow"), backdrop: o<boolean>(w.id, "backdrop"), dots: o<boolean>(w.id, "dots") }}
              />
              {o<boolean>(w.id, "rest") && top.length > 3 && <PodiumRest artists={top.slice(3, 10)} />}
            </section>
          );
        return (
          <Shelf
            key={w.id}
            title="Топ исполнителей"
            aside={`по времени прослушивания · ${home?.top_period}`}
            view={view}
            rows={rows} size={size} bare={bare}
            lines={lines}
            ranked
            items={top.slice(0, count).map((a) => ({
              key: a.name,
              cover: a.cover,
              title: a.name,
              sub: view === "rank" || view === "pages" ? plays(a.plays) : hours(a.listened_ms),
              metric: hours(a.listened_ms),
              round: true,
              artist: a.name,
              onClick: () => go({ page: "artist", name: a.name }),
              onPlay: () => quick.artist(a.name),
              onMenu: (e: React.MouseEvent) => useMenu.getState().showArtist(e, a.name),
            }))}
          />
        );
      case "recent":
        if (o<string>(w.id, "view") === "tiles")
          return (
            <section key={w.id} className="mb-10">
              <SectionTitle>Недавно играло</SectionTitle>
              {recent.length ? (
                <Recent items={recent.slice(0, count)} plain={o<boolean>(w.id, "plate") === false} />
              ) : (
                <p className="px-6 text-sm text-muted">Здесь появится то, что вы слушали. Начните с библиотеки или плейлиста.</p>
              )}
            </section>
          );
        return (
          <Shelf
            key={w.id}
            title="Недавно играло"
            view={view}
            rows={rows} size={size} bare={bare}
            lines={lines}
            empty="Здесь появится то, что вы слушали. Начните с библиотеки или плейлиста."
            items={recent.slice(0, count).map((it) => ({
              key: `${it.kind}:${it.id}`,
              cover: it.cover,
              title: it.title,
              sub: recentAct.label(it) + it.subtitle,
              onClick: () => recentAct.open(it),
              onPlay: () => void recentAct.play(it),
              onMenu: (e) => recentAct.menu(e, it),
            }))}
          />
        );
      case "added-albums":
        return <Shelf key={w.id} title="Добавленные альбомы" view={view} rows={rows} size={size} bare={bare} items={added.slice(0, count).map(albumItem)} />;
      case "playlists":
        return (
          <Shelf
            key={w.id}
            title="Плейлисты"
            view={view}
            rows={rows} size={size} bare={bare}
            items={(playlists ?? []).map((p) => ({
              key: p.id,
              cover: p.cover,
              title: p.name,
              sub: `${p.count} ${plural(p.count, "трек", "трека", "треков")}`,
              onClick: () => go({ page: "playlist", id: p.id }),
              onMenu: (e) => showPlaylist(e, p),
              onPlay: async () => {
                const pl = await api.playlist(p.id);
                playContext(pl.items, null, { source: "playlist", id: p.id, name: pl.name });
              },
            }))}
          />
        );
      case "fav-albums":
        return (
          <Shelf
            key={w.id}
            title="Любимые альбомы"
            view={view}
            rows={rows} size={size} bare={bare}
            empty="Отмечайте альбомы сердечком на их странице."
            items={(favs ?? [])
              .filter((f) => f.kind === "album")
              .map((f) => ({
                key: f.key,
                cover: f.cover,
                title: f.name,
                sub: f.sub,
                onClick: () => go({ page: "album", id: f.key }),
                onPlay: () => quick.album(f.key, f.name),
                onMenu: (e) => useMenu.getState().showAlbum(e, f.key, f.name),
              }))}
          />
        );
      case "fav-artists":
        return (
          <Shelf
            key={w.id}
            title="Любимые исполнители"
            view={view}
            rows={rows} size={size} bare={bare}
            empty="Отмечайте исполнителей сердечком на их странице."
            items={(favs ?? [])
              .filter((f) => f.kind === "artist")
              .map((f) => ({
                key: f.key,
                cover: f.cover,
                title: f.name,
                sub: "Исполнитель",
                round: true,
                artist: f.name,
                onClick: () => go({ page: "artist", name: f.name }),
                onPlay: () => quick.artist(f.name),
                onMenu: (e: React.MouseEvent) => useMenu.getState().showArtist(e, f.name),
              }))}
          />
        );
      case "liked-tracks": {
        let l = (tracks ?? []).filter((t) => t.liked > 0);
        l = o<string>(w.id, "order") === "plays" ? l.sort((a, b) => (playsOf.get(b.id) ?? 0) - (playsOf.get(a.id) ?? 0)) : l.sort((a, b) => b.added_at - a.added_at);
        return (
          <Shelf
            key={w.id}
            title="Любимые треки"
            view={view}
            rows={rows} size={size} bare={bare}
            lines={lines}
            listLimit={10}
            onAll={() => go({ page: "library", tab: "liked" })}
            empty="Ставьте сердечко трекам — они появятся здесь."
            items={trackItems(l, "Любимые треки", (t) => plays(playsOf.get(t.id) ?? 0))}
          />
        );
      }
      case "top-tracks": {
        const byId = new Map((tracks ?? []).map((t) => [t.id, t]));
        const l = (stats ?? [])
          .filter((x) => x.plays > 0 && byId.has(x.id))
          .sort((a, b) => b.plays - a.plays)
          .slice(0, count)
          .map((x) => byId.get(x.id)!);
        return <Shelf key={w.id} title="Топ треков" aside="за всё время" view={view} rows={rows} size={size} bare={bare} lines={lines} ranked items={trackItems(l, "Топ треков", (t) => plays(playsOf.get(t.id) ?? 0))} />;
      }
      case "discoveries":
        return (
          <div key={w.id} className="mb-10">
            <Discoveries limit={count} />
          </div>
        );
    }
    return null;
  };

  return (
    // no margin under the last block: with it a page that fits could still be scrolled, to nothing
    <div data-home className="pb-6 [&>*:last-child]:mb-0">
      {running && (
        <div className="mx-6 mb-6 border-l-2 border-accent bg-surface-2 px-4 py-3 text-sm">
          Импорт: {running.done}/{running.total}
          <div className="mt-2 h-0.5 bg-surface-3">
            <div className="h-0.5 bg-accent" style={{ width: `${running.total ? (running.done / running.total) * 100 : 0}%` }} />
          </div>
        </div>
      )}
      {empty && (
        <div className="mx-6 mb-6 border-l-2 border-accent bg-surface-2 p-5">
          <div className="font-semibold">Библиотека пуста</div>
          <p className="mt-1 text-sm text-muted">Импортируйте папку с музыкой: исходные файлы останутся на месте. Или найдите песню в поиске: её можно слушать сразу, а понравившуюся добавить.</p>
          <button className="mt-3 rounded-full bg-accent px-4 py-1.5 text-sm font-medium text-accent-fg" onClick={() => go({ page: "settings" })}>
            Открыть настройки
          </button>
        </div>
      )}

      <ZoneRows rows={rows} render={widget} />
    </div>
  );
}
