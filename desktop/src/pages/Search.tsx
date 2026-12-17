import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { create } from "zustand";

import { tookShareLink } from "../components/Share";
import { TrackList } from "../components/TrackList";
import { ICheck, ICloud, IPause, IPlay, IPlus, ISearch, IX } from "../components/icons";
import { api, type IngestItem, type ScTrack, type SongOption, type Track, type YtTrack } from "../lib/api";
import { fmtTime, nameKey } from "../lib/format";
import { ctxId, useListen } from "../lib/listen";
import { useQuickPlay } from "../lib/play";
import { useMenu } from "../components/ContextMenu";
import { useNav } from "../lib/nav";
import { fresh } from "../lib/pagememory";
import { usePreview } from "../lib/preview";
import { useAlbums, useIngest, useTrackMap, useTracks } from "../lib/queries";
import { usePlayer } from "../player/store";
import { adding, IngestActions, IngestStatusList, STATUS } from "../components/IngestList";
import { Card, grid } from "./common";
import { DzCard } from "./DzAlbum";
import { ScOnly } from "./Album";

const norm = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/ё/g, "е");

// the last query: back from an album / artist (or «Поиск» in the sidebar) shows the same results (owner 2026-12-05);
// forgotten «Память страниц» seconds after leaving the search (owner 2026-12-06)
let lastQ = "";
let leftAt: number | null = null;

/** what goes to Deezer / SoundCloud: the query once typing has stopped, not every letter */
function useSettled(q: string, ms = 350) {
  const [v, setV] = useState(q);
  useEffect(() => {
    const t = setTimeout(() => setV(q), ms);
    return () => clearTimeout(t);
  }, [q, ms]);
  return v;
}

function SearchField({ q, setQ, className = "", ...rest }: { q: string; setQ: (v: string) => void; className?: string } & Omit<React.InputHTMLAttributes<HTMLInputElement>, "className">) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className={`flex min-w-60 flex-1 items-center gap-3 rounded-full bg-surface-2 px-4 py-2.5 focus-within:ring-1 focus-within:ring-accent ${className}`}>
      <ISearch size={20} className="text-muted" />
      <input
        id="search-input"
        ref={input}
        value={q}
        onChange={(e) => tookShareLink(e.target.value) || setQ(e.target.value)}
        placeholder="Трек, альбом, исполнитель или ссылка"
        className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-faint"
        {...rest}
      />
      {q && (
        <button
          title="Очистить"
          onClick={() => {
            setQ("");
            input.current?.focus();
          }}
          className="-mr-1.5 rounded-full p-1 text-muted hover:bg-surface-3 hover:text-fg"
        >
          <IX size={16} />
        </button>
      )}
    </div>
  );
}

/** «Поиск» as a block of «Главная»: the same results in a panel over the page, down to the bottom of the window. */
export function HomeSearch() {
  const [q, setQState] = useState(() => (fresh(leftAt) ? lastQ : ""));
  const [open, setOpen] = useState(false); // the text is remembered, the panel opens only when asked
  const [room, setRoom] = useState(400);
  const box = useRef<HTMLDivElement>(null);
  const go = useNav((s) => s.go);
  const { data: items } = useIngest();
  const running = (items ?? []).filter((i) => adding(i.status)).length;
  const dq = useDeferredValue(q);
  const web = useSettled(q.trim());
  const setQ = (v: string) => {
    lastQ = v;
    setQState(v);
    setOpen(true);
  };
  useEffect(() => () => void (leftAt = Date.now()), []);
  const shown = open && !!dq.trim();
  useEffect(() => {
    if (!shown) return;
    const main = box.current!.closest("main")!;
    const measure = () => setRoom(Math.max(260, main.getBoundingClientRect().bottom - box.current!.getBoundingClientRect().bottom - 24));
    measure();
    const close = (e: MouseEvent) => !box.current?.contains(e.target as Node) && main.contains(e.target as Node) && setOpen(false);
    const ro = new ResizeObserver(measure);
    ro.observe(main);
    window.addEventListener("mousedown", close);
    return () => {
      ro.disconnect();
      window.removeEventListener("mousedown", close);
    };
  }, [shown]);
  return (
    <div
      ref={box}
      data-home-search
      className="relative z-10 mx-6 mb-6 mt-1 flex items-center gap-3 @max-[700px]:mx-4"
      onKeyDown={(e) => {
        if (e.key !== "Escape" || !shown) return;
        e.stopPropagation();
        setOpen(false);
      }}
    >
      <SearchField q={q} setQ={setQ} onFocus={() => setOpen(true)} onClick={() => setOpen(true)} />
      {running > 0 && (
        <button className="shrink-0 rounded-full bg-surface-2 px-4 py-2 text-sm text-muted hover:text-fg" onClick={() => go({ page: "search", view: "adds" })}>
          Добавления · {running}
        </button>
      )}
      {shown && (
        <div data-results className="@container absolute inset-x-0 top-full mt-2 overflow-y-auto overscroll-contain rounded-lg border border-surface-3 bg-surface pb-5 shadow-2xl" style={{ maxHeight: room }}>
          <InLibrary query={dq} />
          <OnTheWeb query={web} typing={web !== q.trim()} />
          <button className="px-6 pt-5 text-sm text-muted hover:text-fg hover:underline" onClick={() => go({ page: "search", q })}>
            Открыть на всю страницу
          </button>
        </div>
      )}
    </div>
  );
}

export function Search({ initial, view }: { initial?: string; view?: "adds" }) {
  const [q, setQState] = useState(() => (lastQ = initial ?? (fresh(leftAt) ? lastQ : "")));
  const setQ = (v: string) => {
    lastQ = v;
    setQState(v);
    if (view) replace({ page: "search" }); // typing = looking for something
  };
  useEffect(() => () => void (leftAt = Date.now()), []);
  const replace = useNav((s) => s.replace);
  const { data: items } = useIngest();
  const running = (items ?? []).filter((i) => adding(i.status)).length;
  const dq = useDeferredValue(q);
  const web = useSettled(q.trim());
  const tab = (on: boolean) => `rounded-full px-4 py-1.5 text-sm ${on ? "bg-fg text-bg" : "bg-surface-2 text-muted hover:text-fg"}`;

  return (
    <div className="pb-10">
      <div className="sticky top-12 z-10 flex flex-wrap items-center gap-3 border-b border-surface-2 bg-surface px-6 py-3">
        <SearchField q={q} setQ={setQ} autoFocus className="max-w-xl" />
        <div className="flex gap-2">
          <button className={tab(!view)} onClick={() => replace({ page: "search" })}>
            Поиск
          </button>
          <button className={tab(!!view)} onClick={() => replace({ page: "search", view: "adds" })} title="Что скачивается, что добавлено и что не нашлось">
            Добавления{running ? ` · ${running}` : ""}
          </button>
        </div>
      </div>
      {view ? (
        <div className="px-6 pt-5">
          <IngestStatusList />
        </div>
      ) : dq.trim() ? (
        <>
          <InLibrary query={dq} />
          <OnTheWeb query={web} typing={web !== q.trim()} />
        </>
      ) : (
        <div className="max-w-xl space-y-2 px-6 pt-5 text-sm text-muted">
          <p>Hearth ищет сразу в твоей библиотеке и в интернете. Найденное в интернете можно послушать, не добавляя.</p>
          <p>Можно вставить ссылку на трек Spotify, на сет SoundCloud или сообщение от друга из «Поделиться».</p>
        </div>
      )}
    </div>
  );
}

const h2 = "font-display text-xl font-semibold";
const h3 = "px-6 pb-2 pt-5 text-sm font-medium text-muted";
const FEW = 5;

function InLibrary({ query }: { query: string }) {
  const quick = useQuickPlay();
  const { data: tracks } = useTracks();
  const { data: albums } = useAlbums();
  const go = useNav((s) => s.go);
  const playContext = usePlayer((s) => s.playContext);
  const [all, setAll] = useState(false);
  useEffect(() => setAll(false), [query]);
  const res = useMemo(() => {
    const words = norm(query).split(/\s+/).filter(Boolean);
    const hit = (hay: string) => words.every((w) => hay.includes(w));
    const tr: Track[] = [];
    for (const t of tracks ?? []) {
      const hay = norm(`${t.title} ${t.artists.join(" ")} ${t.album ?? ""}`);
      if (hit(hay)) tr.push(t);
    }
    // title matches first
    tr.sort((a, b) => Number(hit(norm(b.title))) - Number(hit(norm(a.title))));
    const al = (albums ?? []).filter((a) => hit(norm(`${a.title} ${a.artists.join(" ")}`))).slice(0, 12);
    const ar = new Map<string, number>();
    for (const t of tracks ?? []) for (const a of t.artists) if (hit(norm(a))) ar.set(a, (ar.get(a) ?? 0) + 1);
    return { tracks: tr.slice(0, 50), albums: al, artists: [...ar.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10) };
  }, [query, tracks, albums]);
  const none = !res.tracks.length && !res.albums.length && !res.artists.length;
  // a long list of own tracks would push the web results out of sight
  const shown = all ? res.tracks : res.tracks.slice(0, FEW);
  return (
    <section>
      <div className="flex items-baseline gap-3 px-6 pb-2 pt-5">
        <h2 className={h2}>В библиотеке</h2>
        {none && <span className="text-sm text-muted">ничего нет</span>}
      </div>
      {res.artists.length > 0 && (
        <div className="flex flex-wrap gap-2 px-6 pb-3 pt-1">
          {res.artists.map(([a, n]) => (
            <button key={a} onClick={() => go({ page: "artist", name: a })} onContextMenu={(e) => useMenu.getState().showArtist(e, a)} className="rounded-full bg-surface-2 px-4 py-1.5 text-sm hover:bg-surface-3">
              {a} <span className="text-faint">· {n}</span>
            </button>
          ))}
        </div>
      )}
      {shown.length > 0 && (
        <TrackList tracks={shown} onPlay={(i) => playContext(res.tracks, i, { source: "search", id: null, name: `Поиск «${query}»` })} />
      )}
      {res.tracks.length > FEW && (
        <button className="px-6 pt-2 text-sm text-muted hover:text-fg hover:underline" onClick={() => setAll(!all)}>
          {all ? "Свернуть" : `Показать ещё ${res.tracks.length - FEW}`}
        </button>
      )}
      {res.albums.length > 0 && (
        <>
          <h3 className={h3}>Альбомы</h3>
          <div className={grid}>
            {res.albums.map((a) => (
              <Card
                key={a.id}
                cover={a.cover}
                title={a.title}
                sub={a.artists.join(", ")}
                onClick={() => go({ page: "album", id: a.id })}
                onPlay={() => quick.album(a.id, a.title)}
                onMenu={(e) => useMenu.getState().showAlbum(e, a.id, a.title)}
              />
            ))}
          </div>
        </>
      )}
    </section>
  );
}

/** One list for everything that is not in the library (owner 2026-12-07: «Альбомы в Deezer», «Найти и добавить» and
 * «История поиска» looked like three blocks without a purpose). Every song: listen / add, its state in the same row. */
function OnTheWeb({ query: q, typing }: { query: string; typing: boolean }) {
  const direct = /open\.spotify\.com|^[A-Za-z]{2}-?[A-Za-z0-9]{3}-?\d{2}-?\d{5}$/.test(q);
  const on = q.length >= 2;
  const opt = { enabled: on && !direct, staleTime: 600_000 };
  const songs = useQuery({ queryKey: ["options", q], queryFn: () => api.ingestOptions(q), ...opt });
  const dz = useQuery({ queryKey: ["dzalbums", q], queryFn: () => api.dzAlbums(q), ...opt });
  // SoundCloud sets: albums released only there («wenaro — 27mix»), or a pasted set link
  const sc = useQuery({ queryKey: ["scalbums", q], queryFn: () => api.scAlbums(q), ...opt });
  const loading = typing || songs.isLoading || dz.isLoading || sc.isLoading;
  const nothing = !direct && !loading && !songs.data?.length && !dz.data?.length && !sc.data?.length;
  const [all, setAll] = useState(false);
  useEffect(() => setAll(false), [q]);
  // the query is an artist of the library: their SoundCloud-only releases too (owner 2026-12-14)
  const { data: tracks } = useTracks();
  const artist = useMemo(() => {
    const k = nameKey(q);
    if (!k) return null;
    for (const t of tracks ?? []) for (const a of t.artists) if (nameKey(a) === k) return a;
    return null;
  }, [q, tracks]);
  if (!on) return null;
  return (
    <section className="mt-8 border-t border-surface-2 pt-1">
      <div className="flex flex-wrap items-baseline gap-x-3 px-6 pb-2 pt-4">
        <h2 className={h2}>В интернете</h2>
        <span className="text-sm text-muted">
          {direct
            ? "ссылка на трек"
            : loading
              ? "ищу…"
              : songs.isError && dz.isError
                ? "Deezer не отвечает, но можно искать по тексту"
                : nothing
                  ? "в каталогах ничего нет"
                  : "клик — послушать, в библиотеку попадёт только то, что добавишь"}
        </span>
      </div>
      {!!songs.data?.length && (
        <div className="px-4">
          {songs.data.slice(0, all ? undefined : FEW).map((o) => (
            <SongRow key={o.deezer_id} o={o} />
          ))}
          {songs.data.length > FEW && !all && (
            <button className="px-2 pt-2 text-sm text-muted hover:text-fg hover:underline" onClick={() => setAll(true)}>
              Показать ещё {songs.data.length - FEW}
            </button>
          )}
        </div>
      )}
      {artist && !typing && <ScOnly name={artist} inSearch />}
      {!!dz.data?.length && (
        <>
          <h3 className={h3}>Альбомы</h3>
          <div className={grid}>
            {dz.data.slice(0, 6).map((a) => (
              <DzCard key={a.deezer_id} a={a} />
            ))}
          </div>
        </>
      )}
      {!!sc.data?.length && (
        <>
          <h3 className={h3}>Альбомы и сеты с SoundCloud</h3>
          <div className={grid}>
            {sc.data.slice(0, 6).map((a) => (
              <DzCard key={`sc${a.deezer_id}`} a={a} />
            ))}
          </div>
        </>
      )}
      {!direct && !typing && !songs.isLoading && <OnSoundCloud q={q} open={!songs.data?.length} />}
      {!direct && !typing && !songs.isLoading && <OnYouTube q={q} />}
      {!loading && <ByText q={q} direct={direct} />}
    </section>
  );
}

/** search result / typed text → its request: the row shows how it goes, also after leaving the page */
const useAsked = create<{ ids: Record<string, string> }>(() => ({ ids: {} }));
function useAsk(key: string, query: string, deezerId?: string, send?: () => Promise<{ id: string }>) {
  const qc = useQueryClient();
  const id = useAsked((s) => s.ids[key]);
  const { data: items } = useIngest();
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);
  const ask = async () => {
    setSending(true);
    setFailed(false);
    try {
      const r = send ? await send() : await api.ingest(query, deezerId);
      useAsked.setState((s) => ({ ids: { ...s.ids, [key]: r.id } }));
      await qc.invalidateQueries({ queryKey: ["ingest"] });
    } catch {
      setFailed(true);
    } finally {
      setSending(false);
    }
  };
  return { it: id ? items?.find((i) => i.id === id) : undefined, ask, sending, failed };
}

const addBtn =
  "flex shrink-0 items-center gap-1.5 rounded-full border border-surface-3 px-3 py-1 text-xs text-fg hover:border-accent disabled:opacity-50";

function Asked({ it }: { it: IngestItem }) {
  return (
    <span className="flex shrink-0 items-center gap-2 text-xs text-muted">
      {adding(it.status) && <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-surface-3 border-t-accent" />}
      {it.status === "done" && <ICheck size={14} />}
      <span title={(it.reasons_json ?? []).join("; ") || it.error || undefined}>{it.status === "done" && it.candidate_json?.already ? "уже была в библиотеке" : STATUS[it.status]}</span>
      <IngestActions it={it} />
    </span>
  );
}

function SongRow({ o }: { o: SongOption }) {
  const go = useNav((s) => s.go);
  const byId = useTrackMap();
  const own = o.track_id ? byId.get(o.track_id) : undefined;
  const { it, ask, sending, failed } = useAsk(`dz:${o.deezer_id}`, `${o.artists.join(", ")} - ${o.title}`, o.deezer_id ?? undefined);
  const id = Number(o.deezer_id);
  const ctx = `dzt:${id}`;
  const on = usePlayer((s) => (own ? s.queue[s.index]?.id === own.id : s.context?.source === "listen" && s.context.id === ctx));
  const playing = usePlayer((s) => s.playing);
  const loading = useListen((L) => !!L.album && ctxId(L.album) === ctx && L.done === 0);
  const cover = o.cover_url?.replace("1000x1000", "120x120") ?? null;
  const play = () => {
    if (on) return usePlayer.getState().toggle();
    if (loading) return;
    usePreview.getState().stop();
    if (own) return usePlayer.getState().playContext([own], 0, { source: "search", id: null, name: "Поиск" });
    const track = {
      deezer_id: id, position: 1, title: o.title, artists: o.artists, duration_ms: o.duration_ms, explicit: o.explicit,
      preview: null, track_id: null, in_library: false, track: null,
    };
    useListen.getState().start({
      single: true, albumId: o.album_id, deezer_id: id, title: o.title, artist: o.artists[0] ?? "", artists: o.artists, cover, cover_small: cover,
      release_date: null, record_type: "single", nb_tracks: 1, explicit: o.explicit, genres: [], tracks: [track], in_library_count: 0,
    });
  };
  return (
    <div
      data-song
      onClick={(e) => !(e.target as HTMLElement).closest("button, [role=button]") && play()}
      className={`group flex cursor-default items-center gap-3 rounded-[4px] px-2 py-1.5 hover:bg-surface-2 ${on ? "text-accent" : ""}`}
    >
      <button onClick={play} className="relative h-10 w-10 shrink-0 overflow-hidden rounded-[3px] bg-surface-3" title={own ? "Слушать" : "Слушать целиком, не добавляя"}>
        {cover && <img src={cover} alt="" loading="lazy" className="h-full w-full object-cover" />}
        <span className={`absolute inset-0 flex items-center justify-center bg-black/45 text-white ${on || loading ? "" : "opacity-0 group-hover:opacity-100"}`}>
          {loading ? (
            <span className="h-4 w-4 animate-spin rounded-full border-2 border-white/30 border-t-white" />
          ) : on && playing ? (
            <IPause size={16} />
          ) : (
            <IPlay size={16} />
          )}
        </span>
      </button>
      <div className="min-w-0 flex-1">
        <div className="flex items-center text-sm">
          <span className="truncate">{o.title}</span>
          {o.explicit && <span className="ml-1.5 rounded-[2px] bg-surface-3 px-1 text-[9px] font-semibold text-muted">E</span>}
        </div>
        <div className="truncate text-xs text-muted">
          {o.artists.join(", ")}
          {o.album && (
            <>
              {" · "}
              {o.album_id ? (
                // a span: the text of a real button cannot be cut in the middle («Big Baby Tape · …» in a narrow window)
                <span
                  role="button"
                  className="hover:text-fg hover:underline"
                  title={`Открыть альбом «${o.album}»`}
                  onClick={() => go({ page: "dzalbum", id: o.album_id!, title: o.album! })}
                >
                  {o.album}
                </span>
              ) : (
                o.album
              )}
            </>
          )}
        </div>
      </div>
      {it ? (
        <Asked it={it} />
      ) : own ? (
        <span className="flex shrink-0 items-center gap-1 text-xs text-muted">
          <ICheck size={14} /> в библиотеке
        </span>
      ) : (
        <button disabled={sending} className={addBtn} onClick={() => void ask()} title="Найти оригинал без цензуры и добавить в библиотеку">
          <IPlus size={13} />
          {failed ? "Не вышло, ещё раз" : "Добавить"}
        </button>
      )}
      <span className="w-10 shrink-0 text-right text-xs tabular-nums text-muted">{fmtTime(o.duration_ms)}</span>
    </div>
  );
}

/** Single uploads on SoundCloud: covers and songs no catalog has (2026-12-12: drowsyy «Люби меня, Алина» found
 * nothing here, and «Найти и добавить» by text went to «Проверить»). Shown by itself when the catalogs have nothing. */
function OnSoundCloud({ q, open }: { q: string; open: boolean }) {
  const [asked, setAsked] = useState(false);
  useEffect(() => setAsked(false), [q]);
  const on = open || asked;
  const sc = useQuery({ queryKey: ["sctracks", q], queryFn: () => api.scTracks(q), enabled: on, staleTime: 600_000 });
  if (!on)
    return (
      <button className="mx-6 mt-4 text-sm text-muted hover:text-fg hover:underline" onClick={() => setAsked(true)}>
        Нет нужной версии? Показать треки с SoundCloud (каверы, ремиксы, то, чего нет в каталогах)
      </button>
    );
  return (
    <>
      <h3 className={h3}>
        Треки с SoundCloud
        <span className="ml-2 text-xs font-normal text-muted">
          {sc.isLoading ? "ищу…" : sc.data?.length ? "добавится именно эта запись, без поиска других версий" : "ничего не нашлось"}
        </span>
      </h3>
      {!!sc.data?.length && (
        <div className="px-4">
          {sc.data.map((t) => (
            <ScRow key={t.id} t={t} />
          ))}
        </div>
      )}
    </>
  );
}

/** Plain YouTube, not YouTube Music (owner 2026-12-17): leaks, fan uploads, songs only put out as a video. Asked for by
 * a button: a YouTube search takes a few seconds and may be refused («not a bot»). */
function OnYouTube({ q }: { q: string }) {
  const [asked, setAsked] = useState(false);
  useEffect(() => setAsked(false), [q]);
  const yt = useQuery({ queryKey: ["yttracks", q], queryFn: () => api.ytTracks(q), enabled: asked, staleTime: 600_000 });
  if (!asked)
    return (
      <button className="mx-6 mt-2 block text-sm text-muted hover:text-fg hover:underline" onClick={() => setAsked(true)}>
        Показать видео с YouTube (сливы, лайвы, то, чего нет в YouTube Music)
      </button>
    );
  const items = yt.data?.items ?? [];
  return (
    <>
      <h3 className={h3}>
        Видео с YouTube
        <span className="ml-2 text-xs font-normal text-muted">
          {yt.isLoading
            ? "ищу на YouTube, это несколько секунд…"
            : yt.isError
              ? "Core не ответил"
              : yt.data?.error
                ? yt.data.error
                : items.length
                  ? "добавится звук именно этого видео, без поиска других версий"
                  : "ничего не нашлось"}
        </span>
      </h3>
      {!!items.length && (
        <div className="px-4">
          {items.map((t) => (
            <YtRow key={t.id} t={t} />
          ))}
        </div>
      )}
    </>
  );
}

function ScRow({ t }: { t: ScTrack }) {
  const byId = useTrackMap();
  const own = t.track_id ? byId.get(t.track_id) : undefined;
  const { it, ask, sending, failed } = useAsk(`sc:${t.id}`, `${t.artists.join(", ")} - ${t.title}`, undefined, () => api.scTrackAdd(t.id));
  const sc = t;
  const play = () => own && usePlayer.getState().playContext([own], 0, { source: "search", id: null, name: "Поиск" });
  const by = t.uploader && !t.artists.some((a) => t.uploader.toLowerCase().includes(a.toLowerCase())) ? ` · загрузил ${t.uploader}` : "";
  return (
    <div className={`flex items-center gap-3 rounded-[4px] px-2 py-1.5 hover:bg-surface-2 ${own ? "cursor-pointer" : "cursor-default"}`} onClick={play}>
      <div className="h-10 w-10 shrink-0 overflow-hidden rounded-[3px] bg-surface-3">
        {t.cover && <img src={t.cover} alt="" loading="lazy" className="h-full w-full object-cover" />}
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className="truncate text-sm">{t.title}</span>
          {sc?.exclusive && (
            <span
              className="flex shrink-0 items-center gap-1 rounded-full bg-surface-3 px-1.5 py-0.5 text-[10px] font-medium text-muted"
              title="Загрузил сам исполнитель, в Deezer этой песни нет"
            >
              <ICloud size={11} className="text-[#ff5500]" />
              только SC
            </span>
          )}
          {sc?.new && <span className="shrink-0 rounded-full bg-accent px-1.5 py-0.5 text-[10px] font-semibold text-accent-fg">новое</span>}
        </div>
        <div className="truncate text-xs text-muted">
          {t.artists.join(", ")}
          {by}
        </div>
      </div>
      {it ? (
        <Asked it={it} />
      ) : own ? (
        <span className="flex shrink-0 items-center gap-1 text-xs text-muted">
          <ICheck size={14} /> в библиотеке
        </span>
      ) : (
        <button disabled={sending} className={addBtn} onClick={() => void ask()} title="Добавить в библиотеку именно эту запись">
          <IPlus size={13} />
          {failed ? "Не вышло, ещё раз" : "Добавить"}
        </button>
      )}
      <span className="w-10 shrink-0 text-right text-xs tabular-nums text-muted">{fmtTime(t.duration_ms)}</span>
    </div>
  );
}

/** ▶ on a YouTube video (owner 2026-12-18): its sound goes to the «Поток» cache and plays; «+ в библиотеку» in the
 * player keeps it. Core answers at once, the row asks again until the file is there. */
const useYtListen = create<{ state: Record<string, { status: "loading" | "failed"; reason?: string | null; since: number }> }>(() => ({ state: {} }));

async function listenYt(t: YtTrack, again = false) {
  const set = (v: { status: "loading" | "failed"; reason?: string | null; since: number } | null) =>
    useYtListen.setState((s) => {
      const state = { ...s.state };
      if (v) state[t.id] = v;
      else delete state[t.id];
      return { state };
    });
  const since = Date.now();
  set({ status: "loading", since });
  const ctx = usePlayer.getState().context;
  for (let i = 0; i < 200; i++) {
    let r;
    try {
      r = await api.ytListen(t, again && i === 0);
    } catch {
      r = null; // Core busy: ask again
    }
    if (r?.status === "ready" && r.track) {
      set(null);
      // started something else meanwhile: that one stays
      if (usePlayer.getState().context === ctx) usePlayer.getState().playContext([r.track], 0, { source: "search", id: null, name: "Видео с YouTube" });
      return;
    }
    if (r?.status === "failed") return set({ status: "failed", reason: r.reason, since });
    await new Promise((ok) => setTimeout(ok, 1500));
  }
  set({ status: "failed", reason: "слишком долго, YouTube не отдал звук", since });
}

function YtRow({ t }: { t: YtTrack }) {
  const byId = useTrackMap();
  const own = t.track_id ? byId.get(t.track_id) : undefined;
  const { it, ask, sending, failed } = useAsk(`yt:${t.id}`, `${t.artists.join(", ")} - ${t.title}`, undefined, () => api.ytTrackAdd(t));
  const ls = useYtListen((s) => s.state[t.id]);
  const [, tick] = useState(0);
  useEffect(() => {
    if (ls?.status !== "loading") return;
    const h = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(h);
  }, [ls?.status]);
  const play = () => {
    if (own) usePlayer.getState().playContext([own], 0, { source: "search", id: null, name: "Поиск" });
    else if (ls?.status !== "loading") void listenYt(t, ls?.status === "failed");
  };
  const long = ls?.status === "loading" && Date.now() - ls.since > 5000;
  return (
    <div className="group flex cursor-pointer items-center gap-3 rounded-[4px] px-2 py-1.5 hover:bg-surface-2" onClick={play}>
      <button
        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[3px] bg-surface-3 text-muted group-hover:text-fg"
        title={own ? "Играть" : "Послушать: звук скачается во временный кэш, «+ в библиотеку» в плеере оставит его"}
      >
        {ls?.status === "loading" ? <span className="h-4 w-4 animate-spin rounded-full border-2 border-surface-2 border-t-accent" /> : <IPlay size={18} />}
      </button>
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm">{t.title}</div>
        <div className="truncate text-xs text-muted">
          {ls?.status === "loading" ? (
            <span className="text-accent">{long ? "качаю звук с YouTube, обычно 5–30 с…" : "качаю звук…"}</span>
          ) : ls?.status === "failed" ? (
            <span className="text-danger">Не вышло: {ls.reason ?? "YouTube не отдал звук"}. Нажми ▶, чтобы попробовать ещё раз</span>
          ) : (
            t.uploader || t.artists.join(", ")
          )}
        </div>
      </div>
      {it ? (
        <Asked it={it} />
      ) : own ? (
        <span className="flex shrink-0 items-center gap-1 text-xs text-muted">
          <ICheck size={14} /> в библиотеке
        </span>
      ) : (
        <button
          disabled={sending}
          className={addBtn}
          onClick={(e) => {
            e.stopPropagation();
            void ask();
          }}
          title="Добавить в библиотеку звук этого видео: название как у видео, исполнитель — кто загрузил"
        >
          <IPlus size={13} />
          {failed ? "Не вышло, ещё раз" : "Добавить"}
        </button>
      )}
      <span className="w-10 shrink-0 text-right text-xs tabular-nums text-muted">{fmtTime(t.duration_ms)}</span>
    </div>
  );
}

/** Not in the catalogs (or a link): search the sources by the text itself. */
function ByText({ q, direct }: { q: string; direct: boolean }) {
  const { it, ask, sending, failed } = useAsk(`q:${q}`, q);
  return (
    <div className="mx-6 mt-6 flex flex-wrap items-center justify-between gap-x-6 gap-y-3 rounded-md bg-surface-2 px-4 py-3">
      <div className="min-w-0">
        <div className="text-sm">{direct ? "Найти трек по ссылке" : "Нет нужного трека?"}</div>
        <div className="text-xs text-muted">
          {direct
            ? "Hearth найдёт оригинал и добавит его в библиотеку."
            : "Напиши «Исполнитель - Название»: Hearth поищет на YouTube, SoundCloud и в других источниках. Если не будет уверен, спросит."}
        </div>
      </div>
      {it ? (
        <Asked it={it} />
      ) : (
        <button disabled={sending} className={addBtn} onClick={() => void ask()}>
          <ISearch size={13} />
          {failed ? "Не вышло, ещё раз" : direct ? "Найти и добавить" : `Найти и добавить «${q.length > 24 ? q.slice(0, 24) + "…" : q}»`}
        </button>
      )}
    </div>
  );
}
