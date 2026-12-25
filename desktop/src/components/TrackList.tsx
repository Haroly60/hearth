// Dense desktop-player track table: one 36px line per track, separate artist/album columns.
// Long lists are virtualized against the page's scroll container (<main>): only the rows in view (+ overscan)
// exist in the DOM, so a 900-track library costs ~40 rows and ~40 cover thumbnails instead of 900.
// Ctrl + click selects rows, Ctrl + right click takes one out (Shift + click: everything up to there), the menu and the heart of a
// selected row then act on all of them (the heart stays a heart with Ctrl held); with `onMove`
// rows are dragged to another place, a selected one takes the whole selection along (a friend's wish, 2026-12-06).
import { CreditTitle, useCredits } from "./CreditTitle";
import { closestCenter, DndContext, type DragEndEvent, DragOverlay, PointerSensor, useSensor, useSensors } from "@dnd-kit/core";
import { SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useVirtualizer } from "@tanstack/react-virtual";
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

import type { PlaylistItem, Track } from "../lib/api";
import { fmtTime, plural } from "../lib/format";
import { useNav, useUI } from "../lib/nav";
import { useLike } from "../lib/queries";
import { usePlayer } from "../player/store";
import { dropAfter, keyOf, moved, pickRows } from "../lib/rows";
import { useDropped } from "../lib/useDropped";
import { useWidth } from "../lib/useWidth";
import { useMenu } from "./ContextMenu";
import { Cover } from "./Cover";
import { ArtistLinks } from "./TrackLinks";
import { IHeart, IPause, IPlay, IX } from "./icons";

export interface TrackListProps {
  tracks: Track[];
  onPlay: (index: number) => void;
  showAlbum?: boolean;
  showArtist?: boolean;
  showCover?: boolean;
  numbering?: "index" | "track_no";
  playlistId?: string;
  /** the order can be changed by dragging: put `keys` (playlist item / track ids) after `after`, null = on top */
  onMove?: (keys: string[], after: string | null) => void;
}

function cols(showArtist: boolean, showAlbum: boolean) {
  return ["2.25rem", "minmax(0,5fr)", showArtist && "minmax(0,3fr)", showAlbum && "minmax(0,3fr)", "1.75rem", "3.25rem"]
    .filter(Boolean)
    .join(" ");
}

const ROW_H = 36; // h-9
const VIRTUAL_FROM = 60; // shorter lists render plainly

export function TrackList({
  tracks: given,
  onPlay,
  showAlbum = true,
  showArtist = true,
  showCover = true,
  numbering = "index",
  playlistId,
  onMove,
}: TrackListProps) {
  const [tracks, dropped] = useDropped(given, keyOf);
  const curId = usePlayer((s) => s.queue[s.index]?.id);
  const playing = usePlayer((s) => s.playing);
  const [ref, width] = useWidth<HTMLDivElement>();
  // columns give way as the window narrows: album first, then artist folds into the title cell
  if (width && width < 760) showAlbum = false;
  if (width && width < 520) showArtist = false;
  const grid = cols(showArtist, showAlbum);
  const keys = useMemo(() => tracks.map(keyOf), [tracks]);
  const [sel, setSel] = useState<ReadonlySet<string>>(() => new Set());
  const anchor = useRef<string | null>(null);
  // only what is on the list now counts: a filtered-out or deleted track is never acted upon unseen
  const chosen = useMemo(() => (sel.size ? tracks.filter((t) => sel.has(keyOf(t))) : []), [tracks, sel]);
  const some = chosen.length > 0;
  const clear = () => {
    anchor.current = null;
    setSel(new Set());
  };
  const onSelect = (key: string, range: boolean) => {
    setSel(pickRows(keys, new Set(chosen.map(keyOf)), key, range ? anchor.current : null));
    anchor.current = key;
  };
  useEffect(() => {
    if (!some) return;
    // capture: before the menu / «Сейчас играет» close themselves on the same Esc
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || useMenu.getState().open || useUI.getState().nowPlaying) return;
      e.preventDefault(); // one thing at a time: the search results stay open
      clear();
    };
    window.addEventListener("keydown", esc, true);
    return () => window.removeEventListener("keydown", esc, true);
  }, [some]);
  const like = useLike();
  // the heart of a selected row likes / unlikes the whole selection, as the clicked row shows it
  const onLike = (t: Track) => {
    const value = t.liked > 0 ? 0 : 1;
    const list = sel.has(keyOf(t)) ? chosen : [t];
    like.mutate({ ids: [...new Set(list.filter((x) => x.liked > 0 !== value > 0).map((x) => x.id))], value });
  };
  const openMenu = (e: React.MouseEvent, list: Track[]) =>
    useMenu.getState().show(e, list, playlistId ? { id: playlistId, itemIds: list.map(keyOf) } : undefined);

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));
  const [drag, setDrag] = useState<Track[] | null>(null);
  const dragged = (key: string) => (sel.has(key) ? chosen : tracks.filter((t) => keyOf(t) === key));
  const onDragEnd = (e: DragEndEvent) => {
    setDrag(null);
    if (!e.over) return;
    const active = String(e.active.id);
    const moving = dragged(active).map(keyOf);
    const after = dropAfter(keys, moving, active, String(e.over.id));
    if (after === undefined) return;
    dropped(moved(tracks, keyOf, moving, after));
    onMove?.(moving, after);
  };

  const row = (t: Track, i: number) => {
    const key = keyOf(t);
    const selected = sel.has(key);
    const r = (
      <Row
        key={key}
        t={t}
        i={i}
        n={numbering === "track_no" ? (t.track_no ?? i + 1) : i + 1}
        active={t.id === curId}
        playing={playing && t.id === curId}
        grid={grid}
        showArtist={showArtist}
        showAlbum={showAlbum}
        showCover={showCover}
        onPlay={onPlay}
        selected={selected}
        selecting={some}
        onSelect={onSelect}
        onClear={clear}
        onLike={onLike}
        onMenu={(e) => openMenu(e, selected ? chosen : [t])}
      />
    );
    return onMove ? (
      <Sortable key={key} id={key}>
        {r}
      </Sortable>
    ) : (
      r
    );
  };
  const rows = tracks.length < VIRTUAL_FROM ? tracks.map(row) : <VirtualRows tracks={tracks} row={row} />;
  return (
    <div ref={ref} className="px-4 pb-8 @max-[700px]:px-2">
      <div
        className="grid h-8 items-center gap-3 border-b border-surface-2 px-2 text-xs font-medium uppercase tracking-[0.08em] text-faint"
        style={{ gridTemplateColumns: grid }}
      >
        <span className="text-right">#</span>
        <span className="truncate">Название</span>
        {showArtist && <span className="truncate">Исполнитель</span>}
        {showAlbum && <span className="truncate">Альбом</span>}
        <span />
        <span className="text-right">Время</span>
      </div>
      <div className="pt-1">
        {onMove ? (
          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            onDragStart={(e) => setDrag(dragged(String(e.active.id)))}
            onDragCancel={() => setDrag(null)}
            onDragEnd={onDragEnd}
          >
            <SortableContext items={keys} strategy={verticalListSortingStrategy}>
              {rows}
            </SortableContext>
            {/* in <body>: <main> is a container, a fixed element inside it is placed relative to it */}
            {createPortal(
              <DragOverlay dropAnimation={null}>
                {drag?.length ? (
                  <div className="flex h-9 w-fit max-w-96 items-center gap-2.5 rounded-sm border border-accent/60 bg-surface-3 px-3 text-sm text-fg">
                    <Cover hash={drag[0].cover} size={64} px={26} rounded="rounded-[3px]" />
                    <span className="truncate">
                      {drag.length > 1 ? `${drag.length} ${plural(drag.length, "трек", "трека", "треков")}` : drag[0].title}
                    </span>
                  </div>
                ) : null}
              </DragOverlay>,
              document.body,
            )}
          </DndContext>
        ) : (
          rows
        )}
      </div>
      {some && (
        <div
          data-selection
          className="sticky bottom-3 z-10 mx-auto mt-3 flex w-fit items-center gap-1 rounded-full border border-surface-3 bg-surface-2 py-1 pl-4 pr-1.5 text-sm shadow-lg"
        >
          <span className="mr-2 whitespace-nowrap tnum">Выбрано: {chosen.length}</span>
          <button className="rounded-full bg-accent px-3 py-1 font-medium text-accent-fg" onClick={(e) => openMenu(e, chosen)}>
            Действия
          </button>
          {chosen.length < tracks.length && (
            <button className="whitespace-nowrap rounded-full px-3 py-1 text-muted hover:text-fg" onClick={() => setSel(new Set(keys))}>
              Выбрать все
            </button>
          )}
          <button className="rounded-full p-1.5 text-muted hover:text-fg" onClick={clear} title="Снять выделение (Esc)">
            <IX size={15} />
          </button>
        </div>
      )}
    </div>
  );
}

function Sortable({ id, children }: { id: string; children: React.ReactNode }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id });
  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={isDragging ? "opacity-40" : ""}
      {...attributes}
      {...listeners}
    >
      {children}
    </div>
  );
}

function VirtualRows({ tracks, row }: { tracks: Track[]; row: (t: Track, i: number) => React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [margin, setMargin] = useState(0);
  const scrollEl = () => ref.current?.closest("main") ?? null;
  // where the list starts inside <main>'s scrollable content (headers above it can change height)
  useLayoutEffect(() => {
    const el = ref.current;
    const m = scrollEl();
    if (!el || !m) return;
    const top = Math.round(el.getBoundingClientRect().top - m.getBoundingClientRect().top + m.scrollTop);
    if (top !== margin) setMargin(top);
  });
  const v = useVirtualizer({
    count: tracks.length,
    getScrollElement: scrollEl,
    estimateSize: () => ROW_H,
    overscan: 12,
    scrollMargin: margin,
    getItemKey: (i) => (tracks[i] as PlaylistItem).item_id ?? `${i}:${tracks[i].id}`,
  });
  const items = v.getVirtualItems();
  return (
    <div ref={ref} style={{ height: v.getTotalSize(), position: "relative" }}>
      <div style={{ position: "absolute", inset: "0 0 auto 0", transform: `translateY(${(items[0]?.start ?? margin) - margin}px)` }}>
        {items.map((it) => row(tracks[it.index], it.index))}
      </div>
    </div>
  );
}

const Row = memo(function Row({
  t,
  i,
  n,
  active,
  playing,
  grid,
  showArtist,
  showAlbum,
  showCover,
  onPlay,
  selected,
  selecting,
  onSelect,
  onClear,
  onLike,
  onMenu,
}: {
  t: Track;
  i: number;
  n: number;
  active: boolean;
  playing: boolean;
  grid: string;
  showArtist: boolean;
  showAlbum: boolean;
  showCover: boolean;
  onPlay: (i: number) => void;
  selected: boolean;
  /** something on the list is selected: a plain click drops the selection instead of playing */
  selecting: boolean;
  onSelect: (key: string, range: boolean) => void;
  onClear: () => void;
  onLike: (t: Track) => void;
  onMenu: (e: React.MouseEvent) => void;
}) {
  const go = useNav((s) => s.go);
  const c = useCredits(t);
  const toggle = usePlayer((s) => s.toggle);
  const pending = useRef<number | undefined>(undefined);
  // a click on the row's empty space plays the track, a double click toggles «любимое»;
  // the single click waits out the double-click window so a double click does not also restart playback
  const onRowClick = (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest("button, a, input, [data-link]")) return;
    clearTimeout(pending.current);
    if (selecting) return onClear();
    if (e.detail > 1) return;
    if (nearControl(e)) return; // a near miss of the heart / a link: nothing, rather than a track started by mistake
    pending.current = window.setTimeout(() => {
      if (!active) onPlay(i);
      else if (!playing) toggle();
    }, 220);
  };
  const onRowDouble = (e: React.MouseEvent) => {
    if (e.ctrlKey || e.metaKey || e.shiftKey || (e.target as HTMLElement).closest("button, a, input, [data-link]")) return;
    clearTimeout(pending.current);
    window.getSelection()?.removeAllRanges();
    onLike(t);
  };
  useEffect(() => () => clearTimeout(pending.current), []);
  return (
    <div
      // anywhere on the row, the title and the artist links too
      onClickCapture={(e) => {
        if (!e.ctrlKey && !e.metaKey && !e.shiftKey) return;
        if ((e.target as HTMLElement).closest("[data-like]")) return; // the heart stays a heart
        e.preventDefault();
        e.stopPropagation();
        clearTimeout(pending.current);
        onSelect(keyOf(t), e.shiftKey);
      }}
      onClick={onRowClick}
      onDoubleClick={onRowDouble}
      // Ctrl + right click takes this row out of the selection (owner 2026-12-06); the menu is the plain right click
      onContextMenu={(e) => {
        if (!e.ctrlKey || window.hearth?.platform === "darwin") return onMenu(e); // on a Mac Ctrl + click IS the right click
        e.preventDefault();
        if (selected) onSelect(keyOf(t), false);
      }}
      data-selected={selected || undefined}
      className={`track-row group grid h-9 cursor-default select-none items-center gap-3 rounded-sm px-2 text-sm ${
        selected ? "bg-accent/20" : active ? "bg-surface-2" : "hover:bg-surface-2"
      }`}
      style={{ gridTemplateColumns: grid }}
    >
      <div className="relative flex justify-end tnum text-[13px] text-faint">
        <span className={`group-hover:invisible ${active ? "text-accent" : ""}`}>{playing ? <EqBars /> : n}</span>
        <button
          className="invisible absolute inset-y-0 right-0 flex items-center text-fg group-hover:visible"
          onClick={() => (active ? toggle() : onPlay(i))}
          title={playing ? "Пауза" : "Играть"}
        >
          {playing ? <IPause size={14} /> : <IPlay size={14} />}
        </button>
      </div>
      <div className="flex min-w-0 items-center gap-2.5">
        {showCover && <Cover hash={t.cover} size={64} px={26} rounded="rounded-[3px]" />}
        <span
          // the hit area reaches the row's height (owner 2026-12-10: a click just above the title started the track)
          className={`-my-2 min-w-[3rem] truncate py-2 ${active ? "font-medium text-accent" : "text-fg"} ${t.album_id ? "cursor-pointer title-link" : ""}`}
          title={t.album ? `${t.title} — альбом «${t.album}»` : t.title}
          data-link={t.album_id ? "" : undefined}
          onClick={(e) => {
            const r = useNav.getState().route;
            if (!t.album_id || (r.page === "album" && r.id === t.album_id)) return;
            e.stopPropagation();
            useNav.getState().go({ page: "album", id: t.album_id });
          }}
        >
          <CreditTitle c={c} />
        </span>
        {t.explicit && (
          <span className="shrink-0 rounded-[3px] border border-faint px-[3px] text-[9px] font-semibold leading-[13px] text-muted" title="Explicit">
            E
          </span>
        )}
        {!showArtist && <span className="min-w-0 shrink-[2] truncate text-muted"><ArtistLinks artists={c.artists} rowMenu={selected} /></span>}
      </div>
      {showArtist && (
        <div className="self-stretch truncate leading-9 text-muted">
          <ArtistLinks artists={c.artists} rowMenu={selected} />
        </div>
      )}
      {showAlbum && (
        <button
          className="self-stretch truncate text-left text-muted hover:text-fg hover:underline"
          onClick={() => t.album_id && go({ page: "album", id: t.album_id })}
          // several rows are selected: their menu, as on the artists
          onContextMenu={(e) => !selected && t.album_id && useMenu.getState().showAlbum(e, t.album_id, t.album ?? "")}
          title={t.album ?? ""}
        >
          {t.album}
        </button>
      )}
      <button
        data-like
        data-hit
        onClick={() => onLike(t)}
        // the whole cell and half of the gaps around it: the 14 px heart was easy to miss, and a miss played the track
        className={`-mx-1.5 flex items-center justify-center self-stretch ${t.liked > 0 ? "text-accent" : "invisible text-faint hover:text-fg group-hover:visible"}`}
        title={t.liked > 0 ? "Убрать из любимых" : "Добавить в любимые"}
      >
        <IHeart size={14} filled={t.liked > 0} />
      </button>
      <span className="text-right tnum text-[13px] text-faint">{fmtTime(t.duration_ms)}</span>
    </div>
  );
});

const NEAR_PX = 8;

/** The click landed within a few pixels of the heart or a link of the row (they are small targets). */
function nearControl(e: React.MouseEvent): boolean {
  const row = e.currentTarget as HTMLElement;
  for (const el of row.querySelectorAll<HTMLElement>("[data-hit], [data-link]")) {
    const r = el.getBoundingClientRect();
    if (!r.width || getComputedStyle(el).visibility === "hidden") continue;
    if (e.clientX >= r.left - NEAR_PX && e.clientX <= r.right + NEAR_PX && e.clientY >= r.top - NEAR_PX && e.clientY <= r.bottom + NEAR_PX)
      return true;
  }
  return false;
}

export function EqBars() {
  return (
    <span className="inline-flex h-3 items-end gap-[2px] text-accent">
      {[0, 1, 2].map((k) => (
        <span
          key={k}
          className="w-[2px] origin-bottom rounded-[1px] bg-current"
          // stepped on one 0.2 s grid (5 frames/s for all bars together): a smooth 60 fps animation made the
          // whole window repaint every frame while the playing row was visible (~13 % of a core, 2026-12-04)
          style={{ animation: `eqbar ${[1.2, 1.0, 1.4][k]}s steps(${[6, 5, 7][k]}, jump-none) ${k * 0.2}s infinite alternate`, height: "100%" }}
        />
      ))}
    </span>
  );
}
