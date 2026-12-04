// Dense desktop-player track table: one 36px line per track, separate artist/album columns.
// Long lists are virtualized against the page's scroll container (<main>): only the rows in view (+ overscan)
// exist in the DOM, so a 900-track library costs ~40 rows and ~40 cover thumbnails instead of 900.
import { useVirtualizer } from "@tanstack/react-virtual";
import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";

import type { PlaylistItem, Track } from "../lib/api";
import { fmtTime } from "../lib/format";
import { useNav } from "../lib/nav";
import { useLike } from "../lib/queries";
import { usePlayer } from "../player/store";
import { useWidth } from "../lib/useWidth";
import { useMenu } from "./ContextMenu";
import { Cover } from "./Cover";
import { IHeart, IPause, IPlay } from "./icons";

export interface TrackListProps {
  tracks: Track[];
  onPlay: (index: number) => void;
  showAlbum?: boolean;
  showArtist?: boolean;
  showCover?: boolean;
  numbering?: "index" | "track_no";
  playlistId?: string;
  renderRow?: (t: Track, i: number, row: React.ReactNode) => React.ReactNode;
}

function cols(showArtist: boolean, showAlbum: boolean) {
  return ["2.25rem", "minmax(0,5fr)", showArtist && "minmax(0,3fr)", showAlbum && "minmax(0,3fr)", "1.75rem", "3.25rem"]
    .filter(Boolean)
    .join(" ");
}

const ROW_H = 36; // h-9
const VIRTUAL_FROM = 60; // shorter lists render plainly

export function TrackList({
  tracks,
  onPlay,
  showAlbum = true,
  showArtist = true,
  showCover = true,
  numbering = "index",
  playlistId,
  renderRow,
}: TrackListProps) {
  const curId = usePlayer((s) => s.queue[s.index]?.id);
  const playing = usePlayer((s) => s.playing);
  const [ref, width] = useWidth<HTMLDivElement>();
  // columns give way as the window narrows: album first, then artist folds into the title cell
  if (width && width < 760) showAlbum = false;
  if (width && width < 520) showArtist = false;
  const grid = cols(showArtist, showAlbum);
  const row = (t: Track, i: number) => {
    const r = (
      <Row
        key={(t as PlaylistItem).item_id ?? t.id}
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
        playlistId={playlistId}
      />
    );
    return renderRow ? renderRow(t, i, r) : r;
  };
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
        {tracks.length < VIRTUAL_FROM ? tracks.map(row) : <VirtualRows tracks={tracks} row={row} />}
      </div>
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
  playlistId,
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
  playlistId?: string;
}) {
  const go = useNav((s) => s.go);
  const like = useLike();
  const showMenu = useMenu((s) => s.show);
  const toggle = usePlayer((s) => s.toggle);
  const item = t as PlaylistItem;
  const pending = useRef<number | undefined>(undefined);
  // a click on the row's empty space plays the track, a double click toggles «любимое»;
  // the single click waits out the double-click window so a double click does not also restart playback
  const onRowClick = (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest("button, a, input, [data-link]")) return;
    clearTimeout(pending.current);
    if (e.detail > 1) return;
    pending.current = window.setTimeout(() => {
      if (!active) onPlay(i);
      else if (!playing) toggle();
    }, 220);
  };
  const onRowDouble = (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest("button, a, input, [data-link]")) return;
    clearTimeout(pending.current);
    window.getSelection()?.removeAllRanges();
    like.mutate({ id: t.id, value: t.liked > 0 ? 0 : 1 });
  };
  useEffect(() => () => clearTimeout(pending.current), []);
  return (
    <div
      onClick={onRowClick}
      onDoubleClick={onRowDouble}
      onContextMenu={(e) => showMenu(e, [t], playlistId && item.item_id ? { id: playlistId, itemId: item.item_id } : undefined)}
      className={`track-row group grid h-9 cursor-default select-none items-center gap-3 rounded-sm px-2 text-sm ${
        active ? "bg-surface-2" : "hover:bg-surface-2"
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
          className={`min-w-[3rem] truncate ${active ? "font-medium text-accent" : "text-fg"} ${t.album_id ? "cursor-pointer hover:underline" : ""}`}
          title={t.album ? `${t.title} — альбом «${t.album}»` : t.title}
          data-link={t.album_id ? "" : undefined}
          onClick={(e) => {
            const r = useNav.getState().route;
            if (!t.album_id || (r.page === "album" && r.id === t.album_id)) return;
            e.stopPropagation();
            useNav.getState().go({ page: "album", id: t.album_id });
          }}
        >
          {t.title}
        </span>
        {t.explicit && (
          <span className="shrink-0 rounded-[3px] border border-faint px-[3px] text-[9px] font-semibold leading-[13px] text-muted" title="Explicit">
            E
          </span>
        )}
        {!showArtist && <span className="min-w-0 shrink-[2] truncate text-muted">{t.artists.join(", ")}</span>}
      </div>
      {showArtist && (
        <div className="truncate text-muted">
          {t.artists.map((a, k) => (
            <span key={a}>
              {k > 0 && ", "}
              <button className="hover:text-fg hover:underline" onClick={() => go({ page: "artist", name: a })}>
                {a}
              </button>
            </span>
          ))}
        </div>
      )}
      {showAlbum && (
        <button
          className="truncate text-left text-muted hover:text-fg hover:underline"
          onClick={() => t.album_id && go({ page: "album", id: t.album_id })}
          title={t.album ?? ""}
        >
          {t.album}
        </button>
      )}
      <button
        onClick={() => like.mutate({ id: t.id, value: t.liked > 0 ? 0 : 1 })}
        className={`justify-self-center ${t.liked > 0 ? "text-accent" : "invisible text-faint hover:text-fg group-hover:visible"}`}
        title={t.liked > 0 ? "Убрать из любимых" : "В любимые"}
      >
        <IHeart size={14} filled={t.liked > 0} />
      </button>
      <span className="text-right tnum text-[13px] text-faint">{fmtTime(t.duration_ms)}</span>
    </div>
  );
});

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
