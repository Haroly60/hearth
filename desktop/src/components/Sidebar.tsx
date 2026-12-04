import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";

import { api } from "../lib/api";
import { type Route, useNav, useUI } from "../lib/nav";
import { useDedup, useFavorites, useIngest, usePlaylists, useTracks } from "../lib/queries";
import { useNarrowWindow } from "../lib/useWidth";
import { useQuickPlay } from "../lib/play";
import { usePlayer } from "../player/store";
import { Cover } from "./Cover";
import { Logo } from "./Logo";
import { SyncIndicator } from "./SyncIndicator";
import { IAlert, IChart, IHeart, IPlay, IHome, ILibrary, IPlus, ISearch, ISettings, IWave } from "./icons";

/** ▶ over a small cover in «Любимое»: plays it instead of opening it. */
function PlayDot({ onPlay, round }: { onPlay: () => void; round?: boolean }) {
  return (
    <span
      role="button"
      title="Играть"
      onClick={(e) => {
        e.stopPropagation();
        onPlay();
      }}
      className={`absolute inset-0 flex items-center justify-center bg-black/55 text-white opacity-0 transition-opacity group-hover/c:opacity-100 ${
        round ? "rounded-full" : "rounded-[3px]"
      }`}
    >
      <IPlay size={14} />
    </span>
  );
}

function NavItem({ r, icon, label, badge, compact }: { r: Route; icon: React.ReactNode; label: string; badge?: number; compact?: boolean }) {
  const route = useNav((s) => s.route);
  const go = useNav((s) => s.go);
  const active = route.page === r.page && !(r.page === "library" && route.page === "library" && route.tab === "liked");
  return (
    <button
      onClick={() => go(r)}
      title={compact ? label : undefined}
      className={`relative flex h-9 w-full items-center gap-3 rounded-sm text-sm transition-colors ${compact ? "justify-center" : "px-3"} ${
        active ? "bg-surface-2 font-medium text-fg" : "text-muted hover:text-fg"
      }`}
    >
      {active && <span className="absolute inset-y-2 left-0 w-0.5 rounded-full bg-accent" />}
      {icon}
      {!compact && <span className="flex-1 text-left">{label}</span>}
      {!!badge && (
        <span
          className={`rounded-full bg-accent px-1.5 text-[11px] font-semibold leading-4 text-accent-fg ${compact ? "absolute right-0.5 top-0.5 px-1 text-[9px]" : ""}`}
        >
          {badge}
        </span>
      )}
    </button>
  );
}

type Filter = "all" | "artist" | "album" | "playlist";

/** "Любимое": favourite artists, favourite albums and playlists in one list (Spotify-style "Your Library"). */
function Favorites() {
  const { data: playlists } = usePlaylists();
  const { data: favs } = useFavorites();
  const route = useNav((s) => s.route);
  const go = useNav((s) => s.go);
  const qc = useQueryClient();
  const [filter, setFilter] = useState<Filter>("all");

  const create = async () => {
    const { id } = await api.createPlaylist(`Мой плейлист №${(playlists?.length ?? 0) + 1}`);
    await qc.invalidateQueries({ queryKey: ["playlists"] });
    go({ page: "playlist", id });
  };

  const items = [
    ...(favs ?? []).map((f) => ({
      type: f.kind as Filter,
      id: `${f.kind}:${f.key}`,
      name: f.name,
      sub: f.kind === "artist" ? "Исполнитель" : `Альбом · ${f.sub}`,
      cover: f.cover,
      route: (f.kind === "artist" ? { page: "artist", name: f.name } : { page: "album", id: f.key }) as Route,
    })),
    ...(playlists ?? []).map((p) => ({
      type: "playlist" as Filter,
      id: `playlist:${p.id}`,
      name: p.name,
      sub: `Плейлист · ${p.count}`,
      cover: p.cover,
      route: { page: "playlist", id: p.id } as Route,
    })),
  ].filter((i) => filter === "all" || i.type === filter);

  const quick = useQuickPlay();
  const { data: allTracks } = useTracks();
  const playContext = usePlayer((s) => s.playContext);
  const playLiked = () => {
    const list = (allTracks ?? []).filter((t) => t.liked > 0).sort((a, b) => b.added_at - a.added_at);
    playContext(list, null, { source: "playlist", id: "liked", name: "Любимые треки" });
  };
  const playItem = async (i: { type: Filter; name: string; route: Route }) => {
    const r = i.route;
    if (r.page === "artist") quick.artist(r.name);
    else if (r.page === "album") quick.album(r.id, i.name);
    else if (r.page === "playlist") {
      const p = await api.playlist(r.id);
      playContext(p.items, null, { source: "playlist", id: r.id, name: p.name });
    }
  };
  const isActive = (r: Route) => JSON.stringify(r) === JSON.stringify(route);
  const chips: [Filter, string][] = [
    ["artist", "Исполнители"],
    ["album", "Альбомы"],
    ["playlist", "Плейлисты"],
  ];

  return (
    <>
      <div className="mt-5 flex items-center justify-between border-t border-surface-2 px-3 pb-2 pt-4">
        <span className="text-xs font-medium uppercase tracking-[0.12em] text-faint">Любимое</span>
        <button className="rounded-sm p-1 text-muted hover:bg-surface-2 hover:text-fg" onClick={create} title="Создать плейлист">
          <IPlus size={14} />
        </button>
      </div>
      <div className="flex flex-wrap gap-1 px-2 pb-2">
        {chips.map(([k, label]) => (
          <button
            key={k}
            onClick={() => setFilter(filter === k ? "all" : k)}
            className={`rounded-full px-2.5 py-0.5 text-xs ${filter === k ? "bg-fg text-bg" : "bg-surface-2 text-muted hover:text-fg"}`}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {(filter === "all" || filter === "playlist") && (
          <button
            onClick={() => go({ page: "library", tab: "liked" })}
            className={`flex h-11 w-full items-center gap-2.5 rounded-sm px-2 text-left ${
              route.page === "library" && route.tab === "liked" ? "bg-surface-2" : "hover:bg-surface-2"
            }`}
          >
            <span className="group/c relative flex h-8 w-8 shrink-0 items-center justify-center rounded-[3px] bg-accent text-accent-fg">
              <IHeart size={14} filled className="group-hover/c:invisible" />
              <PlayDot onPlay={playLiked} />
            </span>
            <span className="min-w-0">
              <span className="block truncate text-sm">Любимые треки</span>
              <span className="block truncate text-xs text-faint">Плейлист</span>
            </span>
          </button>
        )}
        {items.map((i) => (
          <button
            key={i.id}
            onClick={() => go(i.route)}
            className={`flex h-11 w-full items-center gap-2.5 rounded-sm px-2 text-left ${isActive(i.route) ? "bg-surface-2" : "hover:bg-surface-2"}`}
          >
            <span className="group/c relative shrink-0">
              <Cover hash={i.cover} size={64} px={32} rounded={i.type === "artist" ? "rounded-full" : "rounded-[3px]"} artist={i.type === "artist" ? i.name : undefined} />
              <PlayDot onPlay={() => playItem(i)} round={i.type === "artist"} />
            </span>
            <span className="min-w-0">
              <span className={`block truncate text-sm ${isActive(i.route) ? "text-accent" : ""}`}>{i.name}</span>
              <span className="block truncate text-xs text-faint">{i.sub}</span>
            </span>
          </button>
        ))}
        {!items.length && filter !== "all" && filter !== "playlist" && (
          <p className="px-3 py-2 text-xs text-faint">Отмечайте сердечком на странице исполнителя или альбома.</p>
        )}
      </div>
    </>
  );
}

export function Sidebar() {
  const narrow = useNarrowWindow(1180);
  const { sidebarCompact, setSidebarCompact } = useUI();
  const compact = sidebarCompact ?? narrow;
  // a click on the sidebar's empty space folds it to icons / unfolds it (items, buttons and fields keep their clicks)
  const onEmpty = (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest("button, a, input, select, textarea, label, [role=button], [role=switch]")) return;
    if (compact) unfoldedAt.current = Date.now();
    setSidebarCompact(!compact);
  };
  // unfolding moves «Любимое» under the cursor: for a second after it clicks do nothing (no accidental play / open)
  const unfoldedAt = useRef(0);
  const guard = (e: React.MouseEvent) => {
    if (Date.now() - unfoldedAt.current < 1000) {
      e.stopPropagation();
      e.preventDefault();
    }
  };
  const { data: info } = useQuery({ queryKey: ["info"], queryFn: api.info, refetchInterval: 30_000 });
  const { data: ingest } = useIngest();
  const found = (ingest ?? []).filter((i) => i.status === "review" || i.status === "proposed").length;
  const { data: dedup } = useDedup();
  const { data: missing } = useQuery({ queryKey: ["missing"], queryFn: api.missingFiles, staleTime: 60_000 });
  const { data: pending } = useQuery({ queryKey: ["pending"], queryFn: api.pendingDeletes, refetchInterval: 60_000 });
  const review =
    (info?.match?.review ?? 0) + (info?.match?.unmatched ?? 0) + found + (dedup?.artists.length ?? 0) + (dedup?.tracks.length ?? 0) + (dedup?.albums.length ?? 0) + (missing?.length ?? 0) + (pending?.length ?? 0);

  if (compact)
    return (
      <nav className="flex w-14 shrink-0 flex-col gap-1 bg-bg px-1.5 pb-2 pt-3" onClick={onEmpty} title="Развернуть: клик по пустому месту">
        <div className="flex justify-center pb-3" title="Hearth">
          <Logo size={24} />
        </div>
        <NavItem compact r={{ page: "home" }} icon={<IHome size={18} />} label="Главная" />
        <NavItem compact r={{ page: "search" }} icon={<ISearch size={18} />} label="Поиск" />
        <NavItem compact r={{ page: "flow" }} icon={<IWave size={18} />} label="Поток" />
        <NavItem compact r={{ page: "library" }} icon={<ILibrary size={18} />} label="Библиотека" />
        <NavItem compact r={{ page: "stats" }} icon={<IChart size={18} />} label="Статистика" />
        <NavItem compact r={{ page: "review" }} icon={<IAlert size={18} />} label="Проверить" badge={review} />
        <div className="flex-1" />
        <SyncIndicator compact />
        <NavItem compact r={{ page: "settings" }} icon={<ISettings size={16} />} label="Настройки" />
      </nav>
    );

  return (
    <nav className="flex w-60 shrink-0 flex-col bg-bg px-2 pb-2 pt-3" onClick={onEmpty} onClickCapture={guard} onDoubleClickCapture={guard}>
      <div className="font-display flex items-center gap-2 px-3 pb-4 text-[15px] font-semibold tracking-tight">
        <Logo size={22} />
        hearth
      </div>
      <NavItem r={{ page: "home" }} icon={<IHome size={18} />} label="Главная" />
      <NavItem r={{ page: "search" }} icon={<ISearch size={18} />} label="Поиск" />
      <NavItem r={{ page: "flow" }} icon={<IWave size={18} />} label="Поток" />
      <NavItem r={{ page: "library" }} icon={<ILibrary size={18} />} label="Библиотека" />
      <NavItem r={{ page: "stats" }} icon={<IChart size={18} />} label="Статистика" />
      <NavItem r={{ page: "review" }} icon={<IAlert size={18} />} label="Проверить" badge={review} />
      <Favorites />
      <div className="border-t border-surface-2 pt-2">
        <SyncIndicator />
        <NavItem r={{ page: "settings" }} icon={<ISettings size={16} />} label="Настройки" />
      </div>
    </nav>
  );
}
