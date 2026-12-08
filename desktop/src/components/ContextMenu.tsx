import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { create } from "zustand";

import { api, type Track } from "../lib/api";
import { playRadio, waveBy } from "../lib/flow";
import { plural } from "../lib/format";
import { useNav, useUI } from "../lib/nav";
import { useAddFromFlow, useAddToPlaylist, useLike, usePlaylists, useTracks } from "../lib/queries";
import { usePlayer } from "../player/store";
import { startCheck } from "../lib/censorcheck";
import { openComplaint } from "../lib/complaint";
import { useToast } from "../lib/toast";
import { sendToFriend } from "./FriendOffers";
import { shareFile, type ShareIds, type ShareKind, shareLink } from "./Share";

interface MenuState {
  open: boolean;
  x: number;
  y: number;
  tracks: Track[];
  playlist?: { id: string; itemIds: string[] };
  /** a library album (right click on its card / page header, owner 2026-12-05) */
  album?: { id: string; title: string };
  /** only «Поделиться»: a playlist, the button of an album / playlist page */
  share?: { name: string; ids: ShareIds; kind: ShareKind };
  show(e: React.MouseEvent, tracks: Track[], playlist?: { id: string; itemIds: string[] }): void;
  showAlbum(e: React.MouseEvent, id: string, title: string): void;
  showShare(e: React.MouseEvent, name: string, ids: ShareIds, kind: ShareKind): void;
  close(): void;
}

export const useMenu = create<MenuState>((set) => ({
  open: false,
  x: 0,
  y: 0,
  tracks: [],
  show(e, tracks, playlist) {
    e.preventDefault();
    e.stopPropagation();
    set({ open: true, x: e.clientX, y: e.clientY, tracks, playlist, album: undefined, share: undefined });
  },
  showAlbum(e, id, title) {
    e.preventDefault();
    e.stopPropagation();
    set({ open: true, x: e.clientX, y: e.clientY, tracks: [], playlist: undefined, album: { id, title }, share: undefined });
  },
  showShare(e, name, ids, kind) {
    e.preventDefault();
    e.stopPropagation();
    set({ open: true, x: e.clientX, y: e.clientY, tracks: [], playlist: undefined, album: undefined, share: { name, ids, kind } });
  },
  close() {
    set({ open: false });
  },
}));

/** right click on a playlist that is not open */
export const sharePlaylist = (e: React.MouseEvent, p: { id: string; name: string }) =>
  useMenu.getState().showShare(e, p.name, async () => (await api.playlist(p.id)).items.map((t) => t.id), "playlist");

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

function Submenu({ label, children }: { label: string; children: React.ReactNode }) {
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
      <Item>
        {label} <span className="text-faint">›</span>
      </Item>
      {side && <div className={`absolute ${side} max-h-80 min-w-52 max-w-64 overflow-y-auto rounded-[6px] border border-surface-3 bg-surface-2 p-1`}>{children}</div>}
    </div>
  );
}

export function ContextMenu() {
  const { open, x, y, tracks, playlist, album, share, close } = useMenu();
  const { data: allTracks } = useTracks();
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
  const { addNext, addToQueue } = usePlayer.getState();
  const addFromFlow = useAddFromFlow();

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
  if (open && share)
    return (
      <div ref={ref} style={{ left: pos.x, top: pos.y }} className="fixed z-50 min-w-56 max-w-72 rounded-[6px] border border-surface-3 bg-surface-2 p-1">
        <div className="truncate px-3 py-1.5 text-xs text-faint">Поделиться: {share.name}</div>
        {shareItems(share.ids, share.ids, share.name, share.kind)}
      </div>
    );
  if (open && album) {
    const list = (allTracks ?? [])
      .filter((t) => t.album_id === album.id)
      .sort((a, b) => (a.disc_no ?? 1) - (b.disc_no ?? 1) || (a.track_no ?? 999) - (b.track_no ?? 999));
    const ctx = { source: "album" as const, id: album.id, name: album.title };
    return (
      <div ref={ref} style={{ left: pos.x, top: pos.y }} className="fixed z-50 min-w-56 rounded-[6px] border border-surface-3 bg-surface-2 p-1">
        <Item disabled={!list.length} onClick={run(() => usePlayer.getState().playContext(list, null, ctx))}>
          Играть
        </Item>
        <Item disabled={!list.length} onClick={run(() => addNext(list))}>
          Играть следующим
        </Item>
        <Item disabled={!list.length} onClick={run(() => addToQueue(list))}>
          Добавить в очередь
        </Item>
        {!(route.page === "album" && route.id === album.id) && <Item onClick={run(() => go({ page: "album", id: album.id }))}>К альбому</Item>}
        {list.length > 0 && (
          <Submenu label="Поделиться">
            {shareItems(list.map((t) => t.id), list.map((t) => t.id), album.title, "album", `${list[0].artists[0] ?? ""} - ${album.title}`)}
          </Submenu>
        )}
        <div className="my-1 h-px bg-surface-3" />
        <Item
          disabled={!list.length}
          hint="Все треки альбома и их файлы. На других устройствах — после подтверждения."
          onClick={run(async () => {
            if (!confirm(`Удалить альбом «${album.title}» (${list.length} тр.) из библиотеки вместе с файлами?`)) return;
            await api.removeTracks(list.map((t) => t.id));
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
  if (!open || !tracks.length) return null;
  const one = tracks.length === 1 ? tracks[0] : null;
  const mine = tracks.filter((t) => !t.preview).map((t) => t.id); // a «Поток» find is not ours to give yet
  const allLiked = tracks.every((t) => t.liked > 0);
  const what = one ? `«${one.title}»` : `${tracks.length} ${plural(tracks.length, "трек", "трека", "треков")}`;
  const say = (text: string) => useToast.getState().show({ text }, 4000);

  return (
    <div
      ref={ref}
      style={{ left: pos.x, top: pos.y }}
      className="fixed z-50 min-w-56 rounded-[6px] border border-surface-3 bg-surface-2 p-1"
    >
      {one && <Item onClick={run(() => playRadio(one))}>Радио по треку</Item>}
      {one && <Item onClick={run(() => waveBy({ kind: "track", id: one.id, name: one.title }))}>Волна по треку</Item>}
      {one?.album_id && (
        <Item onClick={run(() => waveBy({ kind: "album", id: one.album_id!, name: one.album ?? one.title }))}>Волна по альбому</Item>
      )}
      {tracks.some((t) => t.preview) && (
        <Item onClick={run(() => tracks.filter((t) => t.preview).forEach((t) => addFromFlow.mutate(t.id)))}>+ В библиотеку</Item>
      )}
      <Item onClick={run(() => { addNext(tracks); say(`Заиграет следующим: ${what}`); })}>Играть следующим</Item>
      <Item onClick={run(() => { addToQueue(tracks); say(`В конце очереди: ${what}`); })}>Добавить в очередь</Item>
      <Submenu label="Добавить в плейлист">
        <Item
          onClick={run(async () => {
            const name = one ? one.title : "Новый плейлист";
            const { id } = await api.createPlaylist(name);
            await addTo.mutateAsync({ playlistId: id, trackIds: tracks.map((t) => t.id) });
            qc.invalidateQueries({ queryKey: ["playlists"] });
            go({ page: "playlist", id });
          })}
        >
          + Новый плейлист
        </Item>
        {(playlists ?? []).map((p) => (
          <Item key={p.id} onClick={run(() =>
              addTo.mutate(
                { playlistId: p.id, trackIds: tracks.map((t) => t.id) },
                {
                  onSuccess: ({ added }) => {
                    const had = new Set(tracks.map((t) => t.id)).size - added;
                    if (!added) say(one ? `Уже есть в «${p.name}»: ${what}` : `Все эти треки уже есть в «${p.name}»`);
                    else say(`Добавлено в «${p.name}»: ${had ? `${added}, уже были там: ${had}` : what}`);
                  },
                  onError: () => say(`Не получилось добавить в «${p.name}». Попробуй ещё раз`),
                },
              ),
            )}>
            {p.name}
          </Item>
        ))}
      </Submenu>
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
          onClick={run(async () => {
            const value = allLiked ? 0 : 1;
            for (const t of tracks) if (t.liked > 0 !== value > 0) await api.like(t.id, value);
            refresh();
          })}
        >
          {allLiked ? "Убрать из любимых" : "Добавить в любимые"}
        </Item>
      )}
      {one && one.artists[0] && (
        <Item onClick={run(() => go({ page: "artist", name: one.artists[0] }))}>К исполнителю</Item>
      )}
      {one && one.album_id && <Item onClick={run(() => go({ page: "album", id: one.album_id! }))}>К альбому</Item>}
      <div className="my-1 h-px bg-surface-3" />
      {one && <Item onClick={run(() => setEditing(one.id))}>Редактировать теги</Item>}
      {one && (
        <Item
          hint="Цензура, обрезан, ускорен, не та песня: Hearth найдёт другую версию. Лайки, статистика и места в плейлистах сохранятся"
          onClick={run(() => openComplaint(one))}
        >
          Не та версия…
        </Item>
      )}
      {one && (
        <Item
          hint="Не уверен, есть ли цензура: Hearth сам сравнит файл с другими версиями и скажет, что вышло. Если слова заглушены и нашёлся оригинал, заменит файл"
          onClick={run(() => void startCheck(one))}
        >
          Проверить на цензуру
        </Item>
      )}
      {one && (
        <Item
          onClick={run(async () => {
            const { path } = await api.filePath(one.id);
            if (path) window.hearth?.showInFolder(path);
            else useToast.getState().show({ text: "Файла этого трека нет на этом устройстве" });
          })}
        >
          Показать файл
        </Item>
      )}
      <Item
        hint="Трек, его файл в библиотеке и опустевший альбом. На других устройствах — после подтверждения."
        onClick={run(async () => {
          if (!confirm(`Удалить ${what} из библиотеки вместе с ${one ? "файлом" : "файлами"}?`)) return;
          await api.removeTracks(tracks.map((t) => t.id));
          refresh();
        })}
      >
        <span className="text-danger">Удалить из библиотеки</span>
      </Item>
    </div>
  );
}
