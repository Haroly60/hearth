import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { create } from "zustand";

import { api, coverUrl, type Track } from "../lib/api";
import { type FlowSeed, playAfterThis, playNextList, queueNext, toQueueEnd, turnOn, useFlow, waveBy, waveFrom } from "../lib/flow";
import type { Next } from "../lib/upnext";
import { nameKey, plural } from "../lib/format";
import { type Route, useNav, useUI } from "../lib/nav";
import { artistTracks } from "../lib/play";
import { useAddFromFlow, useAddToPlaylist, useAlbums, useLike, usePlaylists, useTracks } from "../lib/queries";
import { type PlayContext, usePlayer } from "../player/store";
import { openComplaint } from "../lib/complaint";
import { useToast } from "../lib/toast";
import { sendToFriend } from "./FriendOffers";
import { shareFile, type ShareIds, type ShareKind, shareLink } from "./Share";

/** anything that can be played as a whole (owner 2026-12-20: what a listener may want next — liked tracks, a playlist,
 * the library, «Поток», new releases): the same menu wherever it is shown */
export interface ListMenu {
  name: string;
  /** library tracks, or how to get them */
  tracks?: Track[] | (() => Promise<Track[]>);
  ctx?: PlayContext;
  /** waves that start from it */
  waves?: [FlowSeed | null, string][];
  /** what is not in the library: a release, a song from the search */
  next?: Next;
  share?: { ids: ShareIds; kind: ShareKind };
  open?: { label: string; to: Route };
}

interface MenuState {
  open: boolean;
  x: number;
  y: number;
  tracks: Track[];
  playlist?: { id: string; itemIds: string[] };
  /** a library album (right click on its card / page header, owner 2026-12-05) */
  album?: { id: string; title: string };
  /** an artist of the library (right click on their card / ▶, owner 2026-12-14) */
  artist?: string;
  /** only «Поделиться»: a playlist, the button of an album / playlist page */
  share?: { name: string; ids: ShareIds; kind: ShareKind };
  list?: ListMenu;
  showList(e: React.MouseEvent, list: ListMenu): void;
  show(e: React.MouseEvent, tracks: Track[], playlist?: { id: string; itemIds: string[] }): void;
  showAlbum(e: React.MouseEvent, id: string, title: string): void;
  showArtist(e: React.MouseEvent, name: string): void;
  showShare(e: React.MouseEvent, name: string, ids: ShareIds, kind: ShareKind): void;
  close(): void;
}

export const useMenu = create<MenuState>((set) => ({
  open: false,
  x: 0,
  y: 0,
  tracks: [],
  showList(e, list) {
    e.preventDefault();
    e.stopPropagation();
    set({ open: true, x: e.clientX, y: e.clientY, tracks: [], playlist: undefined, album: undefined, artist: undefined, share: undefined, list });
  },
  show(e, tracks, playlist) {
    e.preventDefault();
    e.stopPropagation();
    set({ open: true, x: e.clientX, y: e.clientY, tracks, playlist, album: undefined, artist: undefined, share: undefined, list: undefined });
  },
  showAlbum(e, id, title) {
    e.preventDefault();
    e.stopPropagation();
    set({ open: true, x: e.clientX, y: e.clientY, tracks: [], playlist: undefined, album: { id, title }, artist: undefined, share: undefined, list: undefined });
  },
  showArtist(e, name) {
    e.preventDefault();
    e.stopPropagation();
    set({ open: true, x: e.clientX, y: e.clientY, tracks: [], playlist: undefined, album: undefined, artist: name, share: undefined, list: undefined });
  },
  showShare(e, name, ids, kind) {
    e.preventDefault();
    e.stopPropagation();
    set({ open: true, x: e.clientX, y: e.clientY, tracks: [], playlist: undefined, album: undefined, artist: undefined, share: { name, ids, kind }, list: undefined });
  },
  close() {
    set({ open: false });
  },
}));

/** right click on a playlist that is not open */
export const showPlaylist = (e: React.MouseEvent, p: { id: string; name: string }, items?: Track[]) =>
  useMenu.getState().showList(e, {
    name: p.name,
    tracks: items ?? (async () => (await api.playlist(p.id)).items),
    ctx: { source: "playlist", id: p.id, name: p.name },
    share: { ids: items?.map((t) => t.id) ?? (async () => (await api.playlist(p.id)).items.map((t) => t.id)), kind: "playlist" },
    open: { label: "К плейлисту", to: { page: "playlist", id: p.id } },
  });
/** «Любимые треки», in the order the page plays them */
export const showLiked = (e: React.MouseEvent, all: Track[]) =>
  useMenu.getState().showList(e, {
    name: "Любимые треки",
    tracks: all.filter((t) => t.liked > 0).sort((a, b) => b.added_at - a.added_at),
    ctx: { source: "playlist", id: "liked", name: "Любимые треки" },
    open: { label: "К любимым", to: { page: "library", tab: "liked" } },
  });
export const showLibrary = (e: React.MouseEvent, all: Track[]) =>
  useMenu.getState().showList(e, {
    name: "Вся библиотека",
    tracks: [...all].sort((a, b) => b.added_at - a.added_at),
    ctx: { source: "library", id: "tracks", name: "Библиотека" },
    open: { label: "К библиотеке", to: { page: "library", tab: "tracks" } },
  });
export const showWave = (e: React.MouseEvent, seed: FlowSeed | null, name: string) => useMenu.getState().showList(e, { name, waves: [[seed, name]] });

function Item({ children, onClick, disabled, hint }: { children: React.ReactNode; onClick?: () => void; disabled?: boolean; hint?: string }) {
  return (
    <button
      disabled={disabled}
      title={hint}
      onClick={onClick}
      className="flex w-full items-center justify-between gap-6 rounded px-3 py-2 text-left text-sm hover:bg-surface-3 disabled:cursor-default disabled:text-faint disabled:hover:bg-transparent"
    >
      {children}
    </button>
  );
}

function Submenu({ label, children, onClick }: { label: string; children: React.ReactNode; /** a click on the line itself */ onClick?: () => void }) {
  const [side, setSide] = useState<string | null>(null); // open, and where it has room
  return (
    <div
      className="relative"
      onMouseEnter={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        setSide(`${r.right + 260 > window.innerWidth ? "right-full" : "left-full"} ${r.top + 330 > window.innerHeight ? "bottom-0" : "top-0"}`);
      }}
      onMouseLeave={() => setSide(null)}
    >
      <Item onClick={onClick}>
        <span className="min-w-0 truncate">{label}</span> <span className="text-faint">›</span>
      </Item>
      {side && <div className={`absolute ${side} max-h-80 min-w-52 max-w-64 overflow-y-auto rounded-[6px] border border-surface-3 bg-surface-2 p-1`}>{children}</div>}
    </div>
  );
}

export function ContextMenu() {
  const { open, x, y, tracks, playlist, album, artist, share, list: whole, close } = useMenu();
  const { data: allTracks } = useTracks();
  const { data: allAlbums } = useAlbums();
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x, y });
  const { data: playlists } = usePlaylists();
  const { data: friends } = useQuery({ queryKey: ["friends"], queryFn: api.friends });
  const addTo = useAddToPlaylist();
  const like = useLike();
  const qc = useQueryClient();
  const go = useNav((s) => s.go);
  const route = useNav((s) => s.route);
  const setEditing = useUI((s) => s.setEditing);
  const { addNext } = usePlayer.getState();
  const addFromFlow = useAddFromFlow();
  // a library album that is only partly here (owner 2026-12-21: «добавляется полностью, а не только скачанное»):
  // the whole one by default, the downloaded part by a switch
  const { data: remote } = useQuery({
    queryKey: ["album-remote", album?.id],
    queryFn: () => api.libraryAlbumRemote(album!.id),
    enabled: open && !!album,
    staleTime: 3_600_000,
    retry: 0,
  });
  const [onlyHere, setOnlyHere] = useState(false);
  useEffect(() => setOnlyHere(false), [album?.id, open]);

  useLayoutEffect(() => {
    if (!open || !ref.current) return;
    const r = ref.current.getBoundingClientRect();
    setPos({
      x: Math.min(x, window.innerWidth - r.width - 8),
      y: Math.min(y, window.innerHeight - r.height - 8),
    });
  }, [open, x, y]);

  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) close();
    };
    const k = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("mousedown", h);
    window.addEventListener("keydown", k);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("mousedown", h);
      window.removeEventListener("keydown", k);
      window.removeEventListener("blur", close);
    };
  }, [open, close]);

  const run = (fn: () => void) => () => {
    fn();
    close();
  };
  /** deleted → «Вернуть» for a while, and the «Удалённые» tab keeps it 30 days (owner 2026-12-12) */
  const removed = async (ids: string[], what: string) => {
    await api.removeTracks(ids);
    void qc.invalidateQueries({ queryKey: ["trash"] });
    useToast.getState().show(
      {
        text: `${what} ${ids.length === 1 ? "удалён" : "удалены"} на всех устройствах. 30 дней ${ids.length === 1 ? "его" : "их"} можно вернуть: Библиотека → Удалённые`,
        action: {
          label: "Вернуть",
          run: () =>
            void api.restoreTracks(ids).then(() => {
              for (const k of ["trash", "tracks", "albums"]) void qc.invalidateQueries({ queryKey: [k] });
            }),
        },
      },
      8000,
    );
  };
  const refresh = () => {
    for (const k of ["tracks", "albums", "review", "missing", "favorites", "playlist", "playlists"]) qc.invalidateQueries({ queryKey: [k] });
  };
  /** `files`: those that are ours to give (a «Поток» find is not, yet); a link is only a list */
  const shareItems = (ids: ShareIds, files: ShareIds, name: string, kind: ShareKind, title = name) => {
    const none = Array.isArray(files) && !files.length;
    return (
      <>
        <Item hint="Список треков одним сообщением: друг вставит его в поиск Hearth, и треки найдутся у него сами" onClick={run(() => void shareLink(ids, name, kind))}>
          Скопировать ссылку
        </Item>
        <Item disabled={none} hint="Сами треки одним файлом: для редких, которых нет в интернете. Друг перетащит его в окно Hearth" onClick={run(() => void shareFile(files, name, kind, title))}>
          Сохранить файлом…
        </Item>
        {friends?.enabled && friends.friends.length > 0 && !none && (
          <>
            <div className="my-1 h-px bg-surface-3" />
            {friends.friends.map((f) => (
              <Item
                key={f.device_id}
                hint="Прямо на компьютер друга"
                disabled={!f.online || !!friends.paused}
                onClick={run(async () => void sendToFriend(f, typeof files === "function" ? await files() : files))}
              >
                <span className="truncate">Отправить: {f.name || "друг"}</span>
                {(!f.online || friends.paused) && <span className="shrink-0 text-xs">{friends.paused ? "пауза" : "не в сети"}</span>}
              </Item>
            ))}
          </>
        )}
      </>
    );
  };
  const say = (text: string) => useToast.getState().show({ text }, 4000);
  /** the same three ways for a track, an album, an artist (owner 2026-12-14): instead of the queue, next, at its end */
  const queueItems = (list: Track[], what: string, ctx: Parameters<ReturnType<typeof usePlayer.getState>["playContext"]>[2]) => (
    <>
      <Item disabled={!list.length} onClick={run(() => usePlayer.getState().playContext(list, list.length === 1 ? 0 : null, ctx))}>
        Играть сейчас
        <span className="text-xs text-faint">{usePlayer.getState().queue.length ? "вместо очереди" : ""}</span>
      </Item>
      <Item disabled={!list.length} onClick={run(() => (ctx ? playNextList(list, ctx, what) : (addNext(list), say(`Заиграет следующим: ${what}`))))}>
        Играть следующим
      </Item>
      <Item disabled={!list.length} onClick={run(() => (ctx ? toQueueEnd(list, ctx, what) : (toQueueEnd(list), say(`В конце очереди: ${what}`))))}>
        В конец очереди
      </Item>
    </>
  );
  /** a wave, with the same three ways (owner 2026-12-20); `first` = «Волна по треку»: the track itself opens it */
  const waveItem = (seed: FlowSeed | null, label: string, first?: Track) => {
    const now = run(() => void (first ? waveFrom(first) : waveBy(seed)));
    const cur = usePlayer.getState().current();
    if (!cur) return <Item key={label} onClick={now}>{label}</Item>;
    return (
      <Submenu key={label} label={label} onClick={now}>
        <Item onClick={now}>Включить сейчас</Item>
        <Item hint={`Доиграет «${cur.title}», потом ${label}. Остальная очередь уберётся, её можно вернуть`} onClick={run(() => void useFlow.getState().start(seed, [], { after: true, first }))}>
          После этого трека
        </Item>
        <Item hint="Когда доиграет всё, что в очереди" onClick={run(() => queueNext({ kind: "wave", seed, first }))}>
          В конец очереди
        </Item>
      </Submenu>
    );
  };
  const artistWaves = (name: string) => (
    <>
      {waveItem({ kind: "artist", name }, "Поток по исполнителю")}
      {waveItem({ kind: "artist", name, only: true }, `Только ${name}`)}
    </>
  );
  /** `what`: the tracks in words, `name`: of a new playlist */
  const playlistItems = (list: Track[], what: string, name: string) => {
    const trackIds = list.map((t) => t.id);
    const add = (p: { id: string; name: string }) =>
      addTo.mutate(
        { playlistId: p.id, trackIds },
        {
          onSuccess: ({ added }) => {
            const had = new Set(trackIds).size - added;
            if (!added) say(list.length === 1 ? `Уже есть в «${p.name}»: ${what}` : `Все эти треки уже есть в «${p.name}»`);
            else say(`Добавлено в «${p.name}»: ${had ? `${added}, уже были там: ${had}` : what}`);
          },
          onError: () => say(`Не получилось добавить в «${p.name}». Попробуй ещё раз`),
        },
      );
    return (
      <Submenu label="Добавить в плейлист">
        <Item
          onClick={run(async () => {
            try {
              const { id } = await api.createPlaylist(name);
              await addTo.mutateAsync({ playlistId: id, trackIds });
              go({ page: "playlist", id });
            } catch {
              say("Не получилось создать плейлист. Попробуй ещё раз");
            } finally {
              qc.invalidateQueries({ queryKey: ["playlists"] });
            }
          })}
        >
          + Новый плейлист
        </Item>
        {(playlists ?? []).map((p) => (
          <Item key={p.id} onClick={run(() => add(p))}>
            {p.name}
          </Item>
        ))}
      </Submenu>
    );
  };
  if (open && share)
    return (
      <div ref={ref} style={{ left: pos.x, top: pos.y }} className="fixed z-50 min-w-56 max-w-72 rounded-[6px] border border-surface-3 bg-surface-2 p-1">
        <div className="truncate px-3 py-1.5 text-xs text-faint">Поделиться: {share.name}</div>
        {shareItems(share.ids, share.ids, share.name, share.kind)}
      </div>
    );
  if (open && whole) {
    const { name, ctx, next } = whole;
    const src = whole.tracks;
    const ready = Array.isArray(src) ? src : null;
    const use = (fn: (l: Track[]) => void) =>
      run(async () => {
        try {
          const l = typeof src === "function" ? await src() : (src ?? []);
          if (l.length) fn(l);
          else say(`«${name}»: здесь пока нет треков`);
        } catch {
          say(`«${name}» не включается: Hearth не ответил. Попробуй ещё раз`);
        }
      });
    const empty = !!ready && !ready.length;
    return (
      <div ref={ref} style={{ left: pos.x, top: pos.y }} className="fixed z-50 min-w-56 max-w-72 rounded-[6px] border border-surface-3 bg-surface-2 p-1">
        <div className="truncate px-3 py-1.5 text-xs text-faint">{name}</div>
        {src && ctx && (
          <>
            <Item disabled={empty} onClick={use((l) => usePlayer.getState().playContext(l, null, ctx))}>
              Играть сейчас
              <span className="text-xs text-faint">{usePlayer.getState().queue.length ? "вместо очереди" : ""}</span>
            </Item>
            <Item disabled={empty} onClick={use((l) => playNextList(l, ctx, name))}>
              Играть следующим
            </Item>
            <Item disabled={empty} onClick={use((l) => toQueueEnd(l, ctx, name))}>
              В конец очереди
            </Item>
          </>
        )}
        {next && (
          <>
            <Item hint="Целиком, не добавляя в библиотеку" onClick={run(() => void turnOn(next))}>
              Слушать сейчас
            </Item>
            <Item hint="Доиграет этот трек, потом начнётся это. Если ещё не скачалось, будет короткая пауза" onClick={run(() => playAfterThis(next))}>
              Играть следующим
            </Item>
            <Item hint="Когда доиграет всё, что в очереди. В библиотеку не добавляется" onClick={run(() => queueNext(next))}>
              В конец очереди
            </Item>
          </>
        )}
        {whole.waves?.map(([seed, label]) => waveItem(seed, label))}
        {whole.open && JSON.stringify(whole.open.to) !== JSON.stringify(route) && <Item onClick={run(() => go(whole.open!.to))}>{whole.open.label}</Item>}
        {whole.share && !empty && <Submenu label="Поделиться">{shareItems(whole.share.ids, whole.share.ids, name, whole.share.kind)}</Submenu>}
      </div>
    );
  }
  if (open && album) {
    const list = (allTracks ?? [])
      .filter((t) => t.album_id === album.id)
      .sort((a, b) => (a.disc_no ?? 1) - (b.disc_no ?? 1) || (a.track_no ?? 999) - (b.track_no ?? 999));
    const ctx = { source: "album" as const, id: album.id, name: album.title };
    const albumMeta = allAlbums?.find((a) => a.id === album.id);
    const what = `«${album.title}» (${list.length} ${plural(list.length, "трек", "трека", "треков")})`;
    const part = remote && remote.nb_tracks > list.length ? remote : null;
    const release: Next | null = part
      ? { kind: "release", id: part.deezer_id, sc: !!part.sc, title: album.title, artist: list[0]?.artists[0] ?? "", cover: coverUrl(albumMeta?.cover ?? list[0]?.cover ?? null, 250), whole: true }
      : null;
    return (
      <div ref={ref} style={{ left: pos.x, top: pos.y }} className="fixed z-50 min-w-56 rounded-[6px] border border-surface-3 bg-surface-2 p-1">
        {part && (
          <div data-album-part role="radiogroup" className="mx-1 mb-1 flex rounded-full bg-surface-3 p-0.5 text-xs">
            {([
              [false, `Весь альбом · ${part.nb_tracks}`, "Недостающие треки сыграют, не добавляясь в библиотеку"],
              [true, `Скачанное · ${list.length}`, "Только то, что есть в библиотеке"],
            ] as const).map(([v, label, hint]) => (
              <button
                key={label}
                role="radio"
                aria-checked={onlyHere === v}
                title={hint}
                onClick={() => setOnlyHere(v)}
                className={`flex-1 whitespace-nowrap rounded-full px-2.5 py-1 ${onlyHere === v ? "bg-surface-2 text-fg" : "text-muted hover:text-fg"}`}
              >
                {label}
              </button>
            ))}
          </div>
        )}
        {release && !onlyHere ? (
          <>
            <Item onClick={run(() => void turnOn(release))}>
              Играть сейчас
              <span className="text-xs text-faint">{usePlayer.getState().queue.length ? "вместо очереди" : ""}</span>
            </Item>
            <Item hint="Доиграет этот трек, потом начнётся альбом. Недостающие скачаются по ходу" onClick={run(() => playAfterThis(release, `«${album.title}» целиком`))}>
              Играть следующим
            </Item>
            <Item hint="Когда доиграет всё, что в очереди" onClick={run(() => queueNext(release))}>
              В конец очереди
            </Item>
          </>
        ) : (
          queueItems(list, what, ctx)
        )}
        {list.length > 0 && waveItem({ kind: "album", id: album.id, name: album.title }, "Поток по альбому")}
        {list.length > 0 && playlistItems(list, what, album.title)}
        {!(route.page === "album" && route.id === album.id) && <Item onClick={run(() => go({ page: "album", id: album.id }))}>К альбому</Item>}
        {list.length > 0 && (
          <Submenu label="Поделиться">
            {shareItems(list.map((t) => t.id), list.map((t) => t.id), album.title, "album", `${list[0].artists[0] ?? ""} - ${album.title}`)}
          </Submenu>
        )}
        <div className="my-1 h-px bg-surface-3" />
        <Item hint="Любая картинка: обрежется до квадрата. На всех устройствах." onClick={run(() => pickAlbumCover(album.id, refresh))}>
          Сменить обложку…
        </Item>
        {albumMeta?.cover && (
          <Item
            hint="Неверная обложка хуже никакой. На всех устройствах."
            onClick={run(async () => {
              await api
                .removeAlbumCover(album.id)
                .then(() => onCover(album.id, null))
                .catch(() => useToast.getState().show({ text: "Не получилось убрать обложку: Core не ответил" }));
              refresh();
            })}
          >
            Убрать обложку
          </Item>
        )}
        <Item
          disabled={!list.length}
          hint="С каждого устройства. 30 дней альбом можно вернуть: Библиотека → Удалённые."
          onClick={run(async () => {
            if (!confirm(`Удалить альбом «${album.title}» (${list.length} тр.) с этого и других устройств? 30 дней его можно будет вернуть.`)) return;
            await removed(list.map((t) => t.id), `Альбом «${album.title}»`);
            const nav = useNav.getState();
            if (nav.route.page === "album" && nav.route.id === album.id) {
              if (nav.back.length) nav.goBack();
              else nav.go({ page: "home" });
            }
            refresh();
          })}
        >
          <span className="text-danger">Удалить альбом</span>
        </Item>
      </div>
    );
  }
  if (open && artist) {
    const list = artistTracks(allTracks ?? [], artist);
    const what = `${artist} (${list.length} ${plural(list.length, "трек", "трека", "треков")})`;
    return (
      <div ref={ref} style={{ left: pos.x, top: pos.y }} className="fixed z-50 min-w-56 rounded-[6px] border border-surface-3 bg-surface-2 p-1">
        {queueItems(list, what, { source: "artist", id: artist, name: artist })}
        {artistWaves(artist)}
        {list.length > 0 && playlistItems(list, what, artist)}
        {!(route.page === "artist" && nameKey(route.name) === nameKey(artist)) && (
          <Item onClick={run(() => go({ page: "artist", name: artist }))}>К исполнителю</Item>
        )}
      </div>
    );
  }
  if (!open || !tracks.length) return null;
  const one = tracks.length === 1 ? tracks[0] : null;
  const mine = tracks.filter((t) => !t.preview).map((t) => t.id); // a «Поток» find is not ours to give yet
  const allLiked = tracks.every((t) => t.liked > 0);
  const what = one ? `«${one.title}»` : `${tracks.length} ${plural(tracks.length, "трек", "трека", "треков")}`;
  const remove = (
    <Item
      hint="С каждого устройства. 30 дней трек можно вернуть: Библиотека → Удалённые."
      onClick={run(async () => {
        if (!confirm(`Удалить ${what} с этого и других устройств? 30 дней ${one ? "его" : "их"} можно будет вернуть.`)) return;
        await removed(tracks.map((t) => t.id), one ? `«${one.title}»` : what);
        refresh();
      })}
    >
      <span className="text-danger">Удалить из библиотеки</span>
    </Item>
  );

  return (
    <div
      ref={ref}
      style={{ left: pos.x, top: pos.y }}
      className="fixed z-50 min-w-56 rounded-[6px] border border-surface-3 bg-surface-2 p-1"
    >
      {queueItems(tracks, what, { source: "library", id: null, name: one ? one.title : "Выбранные треки" })}
      {one && waveItem({ kind: "track", id: one.id, name: one.title }, "Поток по треку", one)}
      {tracks.some((t) => t.preview) && (
        <Item onClick={run(() => tracks.filter((t) => t.preview).forEach((t) => addFromFlow.mutate(t.id)))}>+ В библиотеку</Item>
      )}
      {playlistItems(tracks, what, one ? one.title : "Новый плейлист")}
      <Submenu label="Поделиться">
        {shareItems(tracks.map((t) => t.id), mine, "", "", one ? `${one.artists.join(", ")} - ${one.title}` : "")}
      </Submenu>
      {playlist && (
        <Item
          onClick={run(async () => {
            await api.removeFromPlaylist(playlist.id, playlist.itemIds);
            qc.invalidateQueries({ queryKey: ["playlist", playlist.id] });
            qc.invalidateQueries({ queryKey: ["playlists"] });
          })}
        >
          Удалить из этого плейлиста
        </Item>
      )}
      <div className="my-1 h-px bg-surface-3" />
      {one && (
        <Item onClick={run(() => like.mutate({ id: one.id, value: one.liked > 0 ? 0 : 1 }))}>
          {one.liked > 0 ? "Убрать из любимых" : "Добавить в любимые"}
        </Item>
      )}
      {!one && (
        <Item
          onClick={run(() => {
            const value = allLiked ? 0 : 1;
            like.mutate({ ids: tracks.filter((t) => t.liked > 0 !== value > 0).map((t) => t.id), value });
          })}
        >
          {allLiked ? "Убрать из любимых" : "Добавить в любимые"}
        </Item>
      )}
      {one && one.artists[0] && !(route.page === "artist" && route.name === one.artists[0]) && (
        <Item onClick={run(() => go({ page: "artist", name: one.artists[0] }))}>К исполнителю</Item>
      )}
      {one && one.album_id && !(route.page === "album" && route.id === one.album_id) && <Item onClick={run(() => go({ page: "album", id: one.album_id! }))}>К альбому</Item>}
      <div className="my-1 h-px bg-surface-3" />
      {one && (
        <Item
          hint="Цензура, обрезан, ускорен, не та песня: Hearth проверит или найдёт другую версию. Лайки, статистика и места в плейлистах сохранятся"
          onClick={run(() => openComplaint(one))}
        >
          Не та версия…
        </Item>
      )}
      {one ? (
        <Submenu label="Ещё">
          <Item onClick={run(() => setEditing(one.id))}>Редактировать теги</Item>
          <Item
            onClick={run(async () => {
              const { path } = await api.filePath(one.id);
              if (path) window.hearth?.showInFolder(path);
              else useToast.getState().show({ text: "Файла этого трека нет на этом устройстве" });
            })}
          >
            Показать файл
          </Item>
          {remove}
        </Submenu>
      ) : (
        remove
      )}
    </div>
  );
}

/** «Сменить обложку…»: a file picker, then the picture goes to Core (cropped to a square there). */
export function pickAlbumCover(id: string, done: () => void) {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = "image/*";
  input.onchange = async () => {
    const f = input.files?.[0];
    if (!f) return;
    try {
      const { cover } = await api.setAlbumCover(id, f);
      onCover(id, cover);
      useToast.getState().show({ text: "Обложка сменилась" });
    } catch {
      useToast.getState().show({ text: "Не получилось: это точно картинка?" });
    }
    done();
  };
  input.click();
}

/** the queue holds copies of the tracks: the player bar shows the new cover (and its accent) at once */
function onCover(albumId: string, cover: string | null) {
  const p = usePlayer.getState();
  for (const id of new Set(p.queue.filter((t) => t.album_id === albumId).map((t) => t.id))) p.patchTrack(id, { cover, palette: null });
}
