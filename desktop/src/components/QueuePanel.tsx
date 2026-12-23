import { CreditTitle, useCredits } from "./CreditTitle";
import { SeedOff } from "./flow/SeedOff";
import {
  closestCenter,
  DndContext,
  type DragEndEvent,
  PointerSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useEffect, useMemo, useRef } from "react";

import { coverUrl, type Track } from "../lib/api";
import { fmtTime, plural } from "../lib/format";
import { nextTitle, turnOn, useFlow } from "../lib/flow";
import type { Next } from "../lib/upnext";
import { useAlbums } from "../lib/queries";
import { useNav, useUI } from "../lib/nav";
import { useUpNext } from "../lib/upnext";
import { useNarrowWindow } from "../lib/useWidth";
import { usePlayer } from "../player/store";
import { useMenu } from "./ContextMenu";
import { Cover } from "./Cover";
import { EqBars } from "./TrackList";
import { IGrip, IPlay, IWave, IX } from "./icons";
import { WindowControls } from "./WindowControls";

// queue entries can repeat the same track, so sortable ids are positional
const keyOf = (i: number, t: Track) => `${i}:${t.id}`;

function QueueRow({ t, i, current, past }: { t: Track; i: number; current: boolean; past: boolean }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: keyOf(i, t) });
  const playIndex = usePlayer((s) => s.playIndex);
  const removeAt = usePlayer((s) => s.removeAt);
  const playing = usePlayer((s) => s.playing);
  const showMenu = useMenu((s) => s.show);
  const c = useCredits(t);
  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition, zIndex: isDragging ? 10 : undefined }}
      data-current={current || undefined}
      data-row
      onClick={(e) => {
        // one click plays (owner 2026-12-05); the grip, ✕ and the title link keep their own clicks
        if ((e.target as HTMLElement).closest("button, [data-link]")) return;
        if (!current) playIndex(i);
      }}
      onContextMenu={(e) => showMenu(e, [t])}
      className={`group flex h-14 cursor-default items-center gap-2 rounded-md pl-1 pr-2 ${
        current ? "bg-surface-3" : "hover:bg-surface-2"
      } ${past ? "opacity-45" : ""} ${isDragging ? "bg-surface-3 outline outline-1 outline-accent/60" : ""}`}
    >
      <button {...attributes} {...listeners} className="cursor-grab p-1 text-faint opacity-0 group-hover:opacity-100 active:cursor-grabbing">
        <IGrip size={14} />
      </button>
      <Cover hash={t.cover} size={96} px={40} rounded="rounded" />
      <div className="min-w-0 flex-1">
        <div className={`flex items-center gap-2 truncate text-sm ${current ? "text-accent" : "text-fg"}`}>
          {current && playing && <EqBars />}
          <span
            className={`truncate ${t.album_id ? "cursor-pointer title-link" : ""}`}
            data-link={t.album_id ? "" : undefined}
            onClick={(e) => {
              if (!t.album_id) return;
              e.stopPropagation();
              useNav.getState().go({ page: "album", id: t.album_id });
            }}
          >
            <CreditTitle c={c} />
          </span>
        </div>
        <div className="truncate text-xs text-muted">{c.artists.join(", ")}</div>
      </div>
      <span className="text-xs tabular-nums text-faint group-hover:hidden">{fmtTime(t.duration_ms)}</span>
      {!current && (
        <button className="hidden text-muted hover:text-fg group-hover:block" onClick={() => removeAt(i)} title="Убрать из очереди">
          <IX size={14} />
        </button>
      )}
    </div>
  );
}

const isWave = (n: Next) => n.kind === "wave" || (n.kind === "list" && n.ctx.source === "wave");

/** «Поток» in the queue (owner 2026-12-21): four of its covers, as its tracks are not one album. A wave that has not
 * started yet has none: what it starts from stands for it (the artist, the album, the track), else its sign. */
function WaveCover({ n }: { n: Next }) {
  const { data: albums } = useAlbums();
  if (n.kind === "list") {
    const c = [...new Set(n.tracks.map((t) => t.cover).filter(Boolean))].slice(0, 4) as string[];
    if (c.length >= 4)
      return (
        <span className="grid h-full w-full grid-cols-2">
          {c.map((h) => (
            <img key={h} src={coverUrl(h, 48) ?? ""} alt="" className="h-full w-full object-cover" />
          ))}
        </span>
      );
    if (c[0]) return <img src={coverUrl(c[0], 96) ?? ""} alt="" className="h-full w-full object-cover" />;
  }
  if (n.kind === "wave") {
    const s = n.seed;
    if (n.first?.cover) return <Cover hash={n.first.cover} size={96} rounded="" className="h-full w-full" />;
    if (s?.kind === "artist") return <Cover hash={null} size={96} rounded="" className="h-full w-full" artist={s.name} />;
    const a = s?.kind === "album" ? albums?.find((x) => x.id === s.id) : null;
    if (a?.cover) return <Cover hash={a.cover} size={96} rounded="" className="h-full w-full" />;
  }
  return <IWave size={18} />;
}

/** what is to come after the queue (lib/upnext.ts): a part of the queue, so without a heading of its own; only what
 * would start by itself (the wave after the end) says so */
function UpNext() {
  const items = useUpNext((s) => s.items);
  const auto = useFlow((s) => s.autoWave);
  const ctx = usePlayer((s) => s.context);
  const repeat = usePlayer((s) => s.repeat);
  const any = usePlayer((s) => s.queue.length > 0);
  const self = auto && any && repeat === "off" && ctx?.source !== "wave" && !items.some(isWave);
  if (!items.length && !self) return null;
  return (
    <div data-upnext className="pt-0">
      {items.map((n, i) => {
        const cover = n.kind === "release" ? n.cover : n.kind === "song" ? n.album.cover_small : n.kind === "list" && !isWave(n) ? coverUrl(n.tracks[0].cover, 96) : null;
        const sub = isWave(n) ? "без конца" : n.kind === "release" ? `${n.whole ? "Альбом целиком" : "Релиз"} · ${n.artist}` : n.kind === "list" ? `${n.tracks.length} ${plural(n.tracks.length, "трек", "трека", "треков")}` : n.kind === "song" ? n.album.artists.join(", ") : "";
        return (
          <div key={i} data-row className="group flex h-14 items-center gap-2 rounded-md pl-2 pr-2 hover:bg-surface-2">
            <button
              title="Включить сейчас"
              onClick={() => void turnOn(n)}
              className="relative flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded bg-surface-3 text-accent"
            >
              {cover ? <img src={cover} alt="" className="h-full w-full object-cover" /> : <WaveCover n={n} />}
              <span className="absolute inset-0 flex items-center justify-center bg-black/55 text-white opacity-0 group-hover:opacity-100">
                <IPlay size={16} />
              </span>
            </button>
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm">{nextTitle(n)}</div>
              <div className="truncate text-xs text-muted">{sub}</div>
            </div>
            <button className="hidden text-muted hover:text-fg group-hover:block" onClick={() => useUpNext.getState().remove(n)} title="Убрать">
              <IX size={14} />
            </button>
          </div>
        );
      })}
      {self && (
        <div data-auto-wave className="flex h-14 items-center gap-2 pl-2 pr-2 opacity-60" title="Можно выключить: Настройки → Воспроизведение → «Поток после окончания»">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded bg-surface-3 text-accent">
            <IWave size={18} />
          </span>
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm">Поток</div>
            <div className="truncate text-xs text-muted">включится сам</div>
          </div>
        </div>
      )}
    </div>
  );
}

/** How wide the open panel is, px. */
export function useQueuePanelWidth(): number {
  const want = useUI((s) => s.queueWidth);
  return useNarrowWindow(1180) ? Math.min(want, 260) : want;
}

/** `right`: at the right edge of the window, under the window's own buttons */
export function QueuePanel({ right }: { right?: boolean }) {
  const queue = usePlayer((s) => s.queue);
  const index = usePlayer((s) => s.index);
  const context = usePlayer((s) => s.context);
  const move = usePlayer((s) => s.move);
  const rotation = usePlayer((s) => s.shuffle && s.repeat === "all" && s.context?.source !== "wave");
  const { queueWidth, setQueueWidth, setQueueOpen } = useUI();
  const width = useQueuePanelWidth();
  const listRef = useRef<HTMLDivElement>(null);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }));
  const ids = useMemo(() => queue.map((t, i) => keyOf(i, t)), [queue]);

  // only rows in view are rendered (a queue can be the whole library); dnd-kit still knows every id
  const v = useVirtualizer({
    count: queue.length,
    getScrollElement: () => listRef.current,
    estimateSize: () => 56, // h-14
    overscan: 8,
    getItemKey: (i) => ids[i],
  });
  // keep the playing track in view when it changes
  useEffect(() => {
    if (index < queue.length) v.scrollToIndex(index, { align: "center" });
  }, [index, queue.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const onDragEnd = (e: DragEndEvent) => {
    if (!e.over || e.active.id === e.over.id) return;
    move(ids.indexOf(String(e.active.id)), ids.indexOf(String(e.over.id)));
  };

  const resizedAt = useRef(0);
  const startResize = (e: React.PointerEvent) => {
    resizedAt.current = Date.now();
    const startX = e.clientX;
    const startW = queueWidth;
    const mv = (ev: PointerEvent) => setQueueWidth(startW + (right ? startX - ev.clientX : ev.clientX - startX));
    const up = () => {
      resizedAt.current = Date.now(); // the click that ends a resize drag must not hide the panel
      window.removeEventListener("pointermove", mv);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", mv);
    window.addEventListener("pointerup", up);
  };

  return (
    <aside
      style={{ width }}
      className={`relative flex shrink-0 flex-col border-surface-2 bg-surface ${right ? "border-l" : "border-r"}`}
      onClick={(e) => {
        // a click on the panel's empty space (not a row, button or the resize handle) hides the queue
        if ((e.target as HTMLElement).closest("button, a, input, [role=button], [data-row], [data-resize]")) return;
        if (Date.now() - resizedAt.current < 300 || window.getSelection()?.toString()) return;
        setQueueOpen(false);
      }}
    >
      {right && (
        <div data-row className="drag-region flex h-12 shrink-0 items-center justify-end px-3">
          <WindowControls />
        </div>
      )}
      <div className={`flex items-start justify-between px-4 pb-2 ${right ? "" : "pt-4"}`}>
        <div className="min-w-0">
          <div className="text-base font-bold">Очередь</div>
          <div className="truncate text-xs text-muted">
            {context?.source === "wave" && context.id != null ? (
              // a wave from a track / artist / album: ✕ goes back to the plain one (owner 2026-12-22)
              <SeedOff full className="-ml-0.5 mt-0.5" />
            ) : context ? (
              context.name
            ) : (
              "Пусто"
            )}
            {queue.length > 0 && rotation ? " · по кругу, недавние реже" : ""}
          </div>
        </div>
        <button className="rounded p-1 text-muted hover:text-fg" onClick={() => setQueueOpen(false)} title="Скрыть очередь (Q)">
          <IX size={16} />
        </button>
      </div>
      <div ref={listRef} className="flex-1 overflow-y-auto px-2 pb-4">
        {queue.length === 0 && <p className="px-3 py-6 text-sm text-faint">Включите что-нибудь, и здесь появится очередь.</p>}
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
          <SortableContext items={ids} strategy={verticalListSortingStrategy}>
            <div style={{ height: v.getTotalSize(), position: "relative" }}>
              <div style={{ position: "absolute", inset: "0 0 auto 0", transform: `translateY(${v.getVirtualItems()[0]?.start ?? 0}px)` }}>
                {v.getVirtualItems().map(({ index: i }) => (
                  <QueueRow key={ids[i]} t={queue[i]} i={i} current={i === index} past={i < index} />
                ))}
              </div>
            </div>
          </SortableContext>
        </DndContext>
        <UpNext />
      </div>
      <div data-resize onPointerDown={startResize} className={`absolute inset-y-0 w-2 ${right ? "-left-1" : "-right-1"} cursor-col-resize hover:bg-accent/30`} />
    </aside>
  );
}
