// Home: what you played last, your top-3 artists (podium: #2 · #1 · #3), then recently added albums.
// In a half-screen window only the first two blocks are shown.
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { DzCard, kindOf } from "./DzAlbum";

import { useMenu } from "../components/ContextMenu";
import { Cover } from "../components/Cover";
import { IPause, IPlay, IWave } from "../components/icons";
import { useFlow, waveBy } from "../lib/flow";
import { plural } from "../lib/format";
import { api, CORE, type Track } from "../lib/api";
import { useListen } from "../lib/listen";
import { useNav } from "../lib/nav";
import { useAlbums, usePlaylists, useTracks } from "../lib/queries";
import { usePlayer } from "../player/store";
import { useQuickPlay } from "../lib/play";
import { Card, HoverPlay, ScrollRow, SectionTitle } from "./common";
import { FlowCard } from "./Flow";

interface RecentItem {
  kind: "album" | "playlist" | "track" | "dzalbum";
  id: string;
  title: string;
  subtitle: string;
  cover: string | null;
  /** dzalbum: a SoundCloud set */
  sc?: boolean;
  artists?: string[];
  /** a «Поток» track not in the library: its row (not in useTracks) */
  track?: Track | null;
}
interface TopArtist {
  name: string;
  listened_ms: number;
  plays: number;
  cover: string | null;
}

const fetchHome = async (): Promise<{ recent: RecentItem[]; top_artists: TopArtist[]; top_period: string }> =>
  (await fetch(`${CORE}/stats/home`)).json();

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

function Recent({ items }: { items: RecentItem[] }) {
  const go = useNav((s) => s.go);
  const byAlbum = useAlbumTracks();
  const { data: tracks } = useTracks();
  const playContext = usePlayer((s) => s.playContext);
  // a click opens (a track → its album); playing is the ▶ button or a double click
  const open = (it: RecentItem) => {
    if (it.kind === "album") go({ page: "album", id: it.id });
    else if (it.kind === "dzalbum") go({ page: "dzalbum", id: Number(it.id), title: it.title, sc: it.sc });
    else if (it.kind === "playlist") go({ page: "playlist", id: it.id });
    else {
      const t = tracks?.find((x) => x.id === it.id);
      if (t?.album_id) go({ page: "album", id: t.album_id });
      else if (t?.artists[0] ?? it.artists?.[0]) go({ page: "artist", name: (t?.artists[0] ?? it.artists?.[0])! });
    }
  };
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
  const play = async (it: RecentItem) => {
    if (it.kind === "album") playContext(byAlbum.get(it.id) ?? [], null, { source: "album", id: it.id, name: it.title });
    else if (it.kind === "dzalbum") {
      const a = await (it.sc ? api.scAlbum(Number(it.id)) : api.dzAlbum(Number(it.id)));
      useListen.getState().start(a, 0);
      go({ page: "dzalbum", id: a.deezer_id, title: a.title, sc: it.sc });
    }
    else if (it.kind === "playlist") {
      const p = await api.playlist(it.id);
      playContext(p.items, null, { source: "playlist", id: it.id, name: p.name });
    } else {
      const t = tracks?.find((x) => x.id === it.id) ?? it.track;
      if (t) playContext([t], 0, { source: "library", id: null, name: t.title });
    }
  };
  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(250px,1fr))] gap-2 px-6 @max-[700px]:px-4">
      {items.map((it) => (
        <div
          key={`${it.kind}:${it.id}`}
          // a track plays with one click (owner 2026-12-05); an album / playlist opens, ▶ plays it
          onClick={() => void (it.kind === "track" ? play(it) : open(it))}
          onDoubleClick={() => it.kind !== "track" && void play(it)}
          onContextMenu={(e) => {
            // right click (owner 2026-12-05): a library album / track gets its menu (play, delete…)
            if (it.kind === "album") useMenu.getState().showAlbum(e, it.id, it.title);
            else if (it.kind === "track") {
              const t = tracks?.find((x) => x.id === it.id) ?? it.track;
              if (t) useMenu.getState().show(e, [t]);
            }
          }}
          className="group flex h-14 cursor-pointer items-center gap-3 overflow-hidden rounded-[4px] bg-surface-2 pr-3 hover:bg-surface-3"
        >
          <Cover hash={it.cover} size={128} px={56} rounded="" />
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-medium">{it.title}</div>
            <div className="truncate text-xs text-muted">
              {it.kind === "album" ? "Альбом · " : it.kind === "dzalbum" ? "Не в библиотеке · " : it.kind === "playlist" ? "" : it.track?.preview ? "Из «Потока» · " : "Трек · "}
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

function Podium({ artists }: { artists: TopArtist[] }) {
  const go = useNav((s) => s.go);
  // visual order: #2, #1, #3
  const slots = [artists[1], artists[0], artists[2]].map((a, i) => ({ a, rank: [2, 1, 3][i] }));
  const quick = useQuickPlay();
  const step = { 1: "h-14", 2: "h-10", 3: "h-7" } as Record<number, string>;
  const size = { 1: "w-40 @max-[700px]:w-28", 2: "w-32 @max-[700px]:w-24", 3: "w-28 @max-[700px]:w-20" } as Record<number, string>;
  return (
    <div className="flex items-end justify-center gap-3 px-6 @max-[700px]:gap-2 @max-[700px]:px-4">
      {slots.map(({ a, rank }) =>
        a ? (
          <button
            key={rank}
            onClick={() => go({ page: "artist", name: a.name })}
            className="group flex min-w-0 flex-1 basis-0 flex-col items-center text-center"
            title={`${a.name}: ${hours(a.listened_ms)}, ${a.plays} прослушиваний`}
          >
            <div className={`${size[rank]} relative mb-3 max-w-full`}>
              <Cover hash={a.cover} size={320} rounded="rounded-full" className="w-full" artist={a.name} />
              <HoverPlay onPlay={() => quick.artist(a.name)} small={rank !== 1} />
            </div>
            <div className="w-full truncate px-1 text-sm font-semibold group-hover:underline">{a.name}</div>
            <div className="mb-2 text-xs tnum text-muted">{hours(a.listened_ms)}</div>
            <div
              className={`${step[rank]} flex w-full items-start justify-center rounded-t-[3px] pt-1 ${
                rank === 1 ? "bg-accent text-accent-fg" : "bg-surface-3 text-fg"
              }`}
            >
              <span className="font-display text-base font-semibold">{rank}</span>
            </div>
          </button>
        ) : (
          <div key={rank} className="flex-1 basis-0" />
        ),
      )}
    </div>
  );
}

/** New releases of the artists you listen to (Core checks once a day, ~1 Deezer request per artist). */
/** «Волна по новинкам» (owner 2026-12-05): the first tile of «Новые релизы» — all of them as one endless wave,
 * no two tracks of a release in a row. Not downloaded tracks come through the «Поток» cache. */
function NewWaveTile({ releases, covers }: { releases: number; covers: (string | null)[] }) {
  const loading = useFlow((s) => s.loading);
  const on = usePlayer((s) => s.context?.source === "wave" && s.context.id === "new");
  const playing = usePlayer((s) => s.playing);
  return (
    <div className="w-40 shrink-0 snap-start">
      <button
        disabled={loading}
        onClick={() => (on ? usePlayer.getState().toggle() : void waveBy({ kind: "new", name: "новинки" }))}
        className="group relative mb-2 block aspect-square w-full overflow-hidden rounded-[4px] bg-surface-2 text-left"
        title="Все новинки ваших исполнителей одной волной: без двух треков одного релиза подряд"
      >
        {/* the newest covers, blurred under the accent: «these releases, mixed» */}
        <div className="absolute inset-0 grid grid-cols-2 opacity-60 blur-[2px] saturate-150">
          {covers.map((c, i) => (c ? <img key={i} src={c} alt="" className="h-full w-full object-cover" /> : <div key={i} />))}
        </div>
        <div className="absolute inset-0 bg-gradient-to-t from-accent/90 via-accent/45 to-transparent" />
        <span className="absolute left-3 top-3 flex h-10 w-10 items-center justify-center rounded-full bg-accent text-accent-fg shadow transition group-hover:scale-110">
          {on && playing ? <IPause size={18} /> : loading ? <IWave size={18} className="animate-pulse" /> : <IWave size={18} />}
        </span>
        <span className="absolute bottom-3 left-3 right-3 text-sm font-semibold leading-tight text-accent-fg">Волна по новинкам</span>
      </button>
      <div className="truncate text-sm font-medium">Всё новое подряд</div>
      <div className="truncate text-xs text-muted">
        {releases} {plural(releases, "релиз", "релиза", "релизов")} · {on ? "играет" : "волной"}
      </div>
    </div>
  );
}

function NewReleases() {
  const { data } = useQuery({ queryKey: ["new-releases"], queryFn: api.newReleases, staleTime: 600_000, refetchInterval: (q) => (q.state.data?.updating ? 5000 : false) });
  const items = data?.items ?? [];
  if (!items.length) return null;
  return (
    <section className="mb-10">
      <SectionTitle aside="ваши исполнители · за 2 месяца · нет в библиотеке">Новые релизы</SectionTitle>
      <ScrollRow>
        <NewWaveTile releases={items.length} covers={items.slice(0, 4).map((a) => a.cover_small ?? a.cover)} />
        {items.map((a) => (
          <div key={a.deezer_id} className="w-40 shrink-0 snap-start">
            <DzCard a={{ ...a, new: false }} sub={[a.artist, a.release_date?.split("-").reverse().slice(0, 2).join("."), kindOf(a)].filter(Boolean).join(" · ")} />
          </div>
        ))}
      </ScrollRow>
    </section>
  );
}

export function Home() {
  const { data: home } = useQuery({ queryKey: ["home"], queryFn: fetchHome, refetchInterval: 60_000 });
  const { data: albums } = useAlbums();
  const { data: tracks } = useTracks();
  const { data: playlists } = usePlaylists();
  const { data: jobs } = useQuery({ queryKey: ["jobs"], queryFn: api.jobs, refetchInterval: 3000 });
  const go = useNav((s) => s.go);
  const playContext = usePlayer((s) => s.playContext);
  const byAlbum = useAlbumTracks();

  const added = useMemo(() => {
    const at = new Map<string, number>();
    for (const t of tracks ?? []) if (t.album_id) at.set(t.album_id, Math.max(at.get(t.album_id) ?? 0, t.added_at));
    return (albums ?? [])
      .filter((a) => !a.absorbed_into) // a single that is also on an album: the album stands for it
      .sort((a, b) => (at.get(b.id) ?? 0) - (at.get(a.id) ?? 0))
      .slice(0, 60); // the latest 60: a row, not the library
  }, [albums, tracks]);

  const running = (jobs ?? []).find((j) => j.status === "running");
  const empty = tracks && tracks.length === 0;
  const recent = home?.recent ?? [];
  const top = home?.top_artists ?? [];

  return (
    <div className="pb-10">
      <h1 className="font-display px-6 pb-5 pt-3 text-3xl font-semibold @max-[700px]:px-4 @max-[700px]:text-2xl">{greeting()}</h1>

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
          <p className="mt-1 text-sm text-muted">Импортируйте папку с музыкой: исходные файлы останутся на месте.</p>
          <button className="mt-3 rounded-full bg-accent px-4 py-1.5 text-sm font-medium text-accent-fg" onClick={() => go({ page: "settings" })}>
            Открыть настройки
          </button>
        </div>
      )}

      <div className="mb-10">
        <FlowCard />
      </div>

      <NewReleases />

      {top.length > 0 && (
        <section className="mb-10">
          <SectionTitle aside={`по времени прослушивания · ${home?.top_period}`}>Топ исполнителей</SectionTitle>
          <Podium artists={top} />
        </section>
      )}

      <section className="mb-10">
        <SectionTitle>Недавно играло</SectionTitle>
        {recent.length ? (
          <Recent items={recent.slice(0, 8)} />
        ) : (
          <p className="px-6 text-sm text-muted">Здесь появится то, что вы слушали. Начните с библиотеки или плейлиста.</p>
        )}
      </section>

      <section className="@max-[860px]:hidden">
        <SectionTitle aside={playlists?.length ? `${playlists.length} плейлистов в боковой панели` : undefined}>
          Добавленные альбомы
        </SectionTitle>
        <ScrollRow>
          {added.map((a) => (
            <div key={a.id} className="w-40 shrink-0 snap-start">
              <Card
                cover={a.cover}
                title={a.title}
                sub={[a.year, a.artists.join(", ")].filter(Boolean).join(" · ")}
                onClick={() => go({ page: "album", id: a.id })}
                onPlay={() => playContext(byAlbum.get(a.id) ?? [], null, { source: "album", id: a.id, name: a.title })}
                onMenu={(e) => useMenu.getState().showAlbum(e, a.id, a.title)}
              />
            </div>
          ))}
        </ScrollRow>
      </section>
    </div>
  );
}
