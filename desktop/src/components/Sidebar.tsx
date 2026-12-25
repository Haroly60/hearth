import { closestCenter, DndContext, type DragEndEvent, PointerSensor, useSensor, useSensors } from "@dnd-kit/core";
import { SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

import { useComplaints } from "../lib/complaint";
import { api } from "../lib/api";
import { arrange, regroup } from "../lib/favorder";
import { useDropped } from "../lib/useDropped";
import { type Item, opt, useLayout, useZone, useZoneAll } from "../lib/layout";
import { type Route, useNav, useUI } from "../lib/nav";
import { useDedup, useFavorites, useIngest, usePlaylists, useTracks } from "../lib/queries";
import { useNarrowWindow } from "../lib/useWidth";
import { useQuickPlay } from "../lib/play";
import { dropAfter, moved } from "../lib/rows";
import { useToast } from "../lib/toast";
import { usePlayer } from "../player/store";
import { Cover } from "./Cover";
import { Logo } from "./Logo";
import { SyncIndicator } from "./SyncIndicator";
import { showLibrary, showLiked, showPlaylist, showWave, useMenu } from "./ContextMenu";
import { IAlbum, IAlert, IChart, IChevron, IHeart, IHome, ILibrary, IMusic, IPlay, IPlaylist, IPlus, ISearch, ISettings, IUser, IUsers, IWave } from "./icons";

const NAV: Record<string, { r: Route; icon: React.ReactNode; label: string }> = {
  home: { r: { page: "home" }, icon: <IHome size={18} />, label: "Главная" },
  search: { r: { page: "search" }, icon: <ISearch size={18} />, label: "Поиск" },
  flow: { r: { page: "flow" }, icon: <IWave size={18} />, label: "Поток" },
  library: { r: { page: "library" }, icon: <ILibrary size={18} />, label: "Библиотека" },
  friends: { r: { page: "friends" }, icon: <IUsers size={18} />, label: "Друзья" },
  stats: { r: { page: "stats" }, icon: <IChart size={18} />, label: "Статистика" },
  review: { r: { page: "review" }, icon: <IAlert size={18} />, label: "Проверить" },
  "lib-artists": { r: { page: "library", tab: "artists" }, icon: <IUser size={18} />, label: "Исполнители" },
  "lib-albums": { r: { page: "library", tab: "albums" }, icon: <IAlbum size={18} />, label: "Альбомы" },
  "lib-playlists": { r: { page: "library", tab: "playlists" }, icon: <IPlaylist size={18} />, label: "Плейлисты" },
  "lib-liked": { r: { page: "library", tab: "liked" }, icon: <IHeart size={18} />, label: "Любимые треки" },
  "lib-tracks": { r: { page: "library", tab: "tracks" }, icon: <IMusic size={18} />, label: "Все треки" },
};

/** library tabs that have their own sidebar item */
function pinnedTabs(): string[] {
  return useLayout
    .getState()
    .zones.sidebar.filter((i) => !i.hidden && i.id.startsWith("lib-"))
    .map((i) => i.id.slice(4));
}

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
  const { data: tracks } = useTracks();
  // what can be played from here: the right click puts it after what plays now
  const menu =
    r.page === "flow"
      ? (e: React.MouseEvent) => showWave(e, null, "Поток")
      : r.page === "library" && r.tab === "liked"
        ? (e: React.MouseEvent) => showLiked(e, tracks ?? [])
        : r.page === "library" && (!r.tab || r.tab === "tracks")
          ? (e: React.MouseEvent) => showLibrary(e, tracks ?? [])
          : undefined;
  // a library tab pinned to the sidebar is active only on its tab; «Библиотека» — on the tabs not pinned
  const active =
    route.page === r.page &&
    (r.page !== "library" || route.page !== "library" || (r.tab ? r.tab === route.tab : !(route.tab && pinnedTabs().includes(route.tab))));
  return (
    <button
      onClick={() => go(r)}
      onContextMenu={menu}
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

/** A row of «Любимое» that can be dragged up and down; a click stays a click. */
function Draggable({ id, children }: { id: string; children: React.ReactNode }) {
  const { listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id });
  return (
    <div
      ref={setNodeRef}
      data-fav={id}
      style={{ transform: transform ? `translateY(${transform.y}px)` : undefined, transition }}
      className={isDragging ? "relative z-10 rounded-sm bg-surface-3 shadow-lg" : ""}
      {...listeners}
    >
      {children}
    </div>
  );
}

type Filter = "all" | "artist" | "album" | "playlist";

/** "Любимое": favourite artists, favourite albums and playlists in one list (Spotify-style "Your Library"). */
function Favorites({ item }: { item: Item }) {
  const { data: playlists } = usePlaylists();
  const chipOrder = useZone("favorites");
  // the start filter's button may be hidden in «Любимое: фильтры»: then everything
  const wanted = opt<string>("sidebar", item, "filter") as Filter;
  const startFilter: Filter = wanted === "all" || chipOrder.some((c) => c.id === wanted) ? wanted : "all";
  const collapsible = opt<boolean>("sidebar", item, "collapsible");
  const withLiked = opt<boolean>("sidebar", item, "liked");
  const folded = !!item.opts?.folded && collapsible;
  const { data: favs } = useFavorites();
  const route = useNav((s) => s.route);
  const go = useNav((s) => s.go);
  const qc = useQueryClient();
  const [filter, setFilter] = useState<Filter>(startFilter);
  useEffect(() => setFilter(startFilter), [startFilter]);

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
  ];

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
  const names: Record<string, string> = { artist: "Исполнители", album: "Альбомы", playlist: "Плейлисты" };
  const chips: [Filter, string][] = chipOrder.map((c) => [c.id as Filter, names[c.id]]);
  // «Любимое» lists in the chips' order (playlists first when they are first)
  const rank = (t: Filter) => {
    const k = chipOrder.findIndex((c) => c.id === t);
    return k < 0 ? 99 : k;
  };
  const { data: order, isPending } = useQuery({ queryKey: ["favorites", "order"], queryFn: api.favoritesOrder });
  const [all, dropped] = useDropped(arrange(items, order ?? [], (t) => rank(t as Filter)), (i) => i.id);
  const save = async (list: typeof all, dragged?: string) => {
    const ids = list.map((i) => i.id);
    await qc.cancelQueries({ queryKey: ["favorites", "order"] });
    qc.setQueryData(["favorites", "order"], ids); // shown at once
    try {
      await api.setFavoritesOrder(ids, dragged);
    } catch {
      useToast.getState().show({ text: "Не получилось запомнить порядок. Попробуй ещё раз" });
    }
    qc.invalidateQueries({ queryKey: ["favorites", "order"] });
  };
  // the buttons put in another order in the settings: the list follows them again
  const chipKey = chipOrder.map((c) => c.id).join();
  const chipsWere = useRef(chipKey);
  useEffect(() => {
    if (chipsWere.current === chipKey) return;
    chipsWere.current = chipKey;
    if (order?.length) void save(regroup(all, (t) => rank(t as Filter)));
  });
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));
  const onDragEnd = (e: DragEndEvent) => {
    if (!e.over) return;
    const id = String(e.active.id);
    const after = dropAfter(shown.map((i) => i.id), [id], id, String(e.over.id));
    if (after === undefined) return;
    // on top of a filtered list: right above the one that was first there
    const first = after ?? all[all.findIndex((i) => i.id === shown[0].id) - 1]?.id ?? null;
    const next = moved(all, (i) => i.id, [id], first);
    dropped(next);
    void save(next, id);
  };
  const hiddenTypes = new Set(["artist", "album", "playlist"].filter((t) => !chipOrder.some((c) => c.id === t)));
  // not in one order first and in another a moment later
  const shown = (isPending ? [] : all).filter((i) => !hiddenTypes.has(i.type) && (filter === "all" || i.type === filter));

  return (
    <>
      <div className="mt-5 flex items-center justify-between border-t border-surface-2 px-3 pb-2 pt-4">
        {collapsible ? (
          <button
            onClick={() => useLayout.getState().setOpt("sidebar", item.id, "folded", !folded)}
            className="flex items-center gap-1 text-xs font-medium uppercase tracking-[0.12em] text-faint hover:text-muted"
            title={folded ? "Развернуть" : "Свернуть"}
          >
            Любимое
            <IChevron dir={folded ? "right" : "down"} size={12} />
          </button>
        ) : (
          <span className="text-xs font-medium uppercase tracking-[0.12em] text-faint">Любимое</span>
        )}
        <button className="rounded-sm p-1 text-muted hover:bg-surface-2 hover:text-fg" onClick={create} title="Создать плейлист">
          <IPlus size={14} />
        </button>
      </div>
      {!folded && (
      <>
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
        {withLiked && (filter === "all" || filter === "playlist") && (
          <button
            onClick={() => go({ page: "library", tab: "liked" })}
            onContextMenu={(e) => showLiked(e, allTracks ?? [])}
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
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
        <SortableContext items={shown.map((i) => i.id)} strategy={verticalListSortingStrategy}>
        {shown.map((i) => (
          <Draggable key={i.id} id={i.id}>
          <button
            onClick={() => go(i.route)}
            onContextMenu={(e) => {
              if (i.route.page === "playlist") showPlaylist(e, { id: i.route.id, name: i.name });
              else if (i.route.page === "album") useMenu.getState().showAlbum(e, i.route.id, i.name);
              else if (i.route.page === "artist") useMenu.getState().showArtist(e, i.route.name);
            }}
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
          </Draggable>
        ))}
        </SortableContext>
        </DndContext>
        {!shown.length && !isPending && filter !== "all" && filter !== "playlist" && (
          <p className="px-3 py-2 text-xs text-faint">Отмечайте сердечком на странице исполнителя или альбома.</p>
        )}
      </div>
      </>
      )}
      {folded && <div className="flex-1" />}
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
  const wrong = (useComplaints().data ?? []).filter((c) => c.status !== "searching").length;
  const { data: dedup } = useDedup();
  const { data: missing } = useQuery({ queryKey: ["missing"], queryFn: api.missingFiles, staleTime: 60_000 });
  const { data: pending } = useQuery({ queryKey: ["pending"], queryFn: api.pendingDeletes, refetchInterval: 60_000 });
  const all = useZoneAll("sidebar");
  const reviewItem = all.find((i) => i.id === "review");
  const mine = opt<boolean>("sidebar", reviewItem, "mine");
  const review =
    found + wrong + (pending?.length ?? 0) +
    (mine ? 0 : (info?.match?.review ?? 0) + (info?.match?.unmatched ?? 0) + (dedup?.artists.length ?? 0) + (dedup?.tracks.length ?? 0) + (dedup?.albums.length ?? 0) + (missing?.length ?? 0));

  const zone = useZone("sidebar");
  // «Проверить» hidden: it still shows up while there is something to check (option «whenNeeded»)
  const items = [...zone];
  if (reviewItem?.hidden && review > 0 && opt<boolean>("sidebar", reviewItem, "whenNeeded")) {
    const at = all.indexOf(reviewItem);
    const before = all.slice(0, at).filter((i) => !i.hidden).length;
    items.splice(before, 0, reviewItem);
  }
  const navs = (c?: boolean) =>
    items.map((i) => {
      if (i.id === "favorites") return c ? null : <Favorites key={i.id} item={i} />;
      const n = NAV[i.id];
      return n ? <NavItem key={i.id} compact={c} r={n.r} icon={n.icon} label={n.label} badge={i.id === "review" ? review : undefined} /> : null;
    });
  const hasFav = items.some((i) => i.id === "favorites");

  if (compact)
    return (
      <nav className="flex w-14 shrink-0 flex-col gap-1 bg-bg px-1.5 pb-2 pt-3" onClick={onEmpty} title="Развернуть: клик по пустому месту">
        <div className="flex justify-center pb-3" title="Hearth">
          <Logo size={24} />
        </div>
        {navs(true)}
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
      {navs()}
      {!hasFav && <div className="flex-1" />}
      <div className="border-t border-surface-2 pt-2">
        <SyncIndicator />
        <NavItem r={{ page: "settings" }} icon={<ISettings size={16} />} label="Настройки" />
      </div>
    </nav>
  );
}
