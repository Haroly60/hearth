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

import type { Track } from "../lib/api";
import { fmtTime } from "../lib/format";
import { useNav, useUI } from "../lib/nav";
import { useNarrowWindow } from "../lib/useWidth";
import { usePlayer } from "../player/store";
import { useMenu } from "./ContextMenu";
import { Cover } from "./Cover";
import { EqBars } from "./TrackList";
import { IGrip, IX } from "./icons";
import { WindowControls } from "./WindowControls";

// queue entries can repeat the same track, so sortable ids are positional
const keyOf = (i: number, t: Track) => `${i}:${t.id}`;

function QueueRow({ t, i, current, past }: { t: Track; i: number; current: boolean; past: boolean }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: keyOf(i, t) });
  const playIndex = usePlayer((s) => s.playIndex);
  const removeAt = usePlayer((s) => s.removeAt);
  const playing = usePlayer((s) => s.playing);
  const showMenu = useMenu((s) => s.show);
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
            className={`truncate ${t.album_id ? "cursor-pointer hover:underline" : ""}`}
            data-link={t.album_id ? "" : undefined}
            onClick={(e) => {
              if (!t.album_id) return;
              e.stopPropagation();
              useNav.getState().go({ page: "album", id: t.album_id });
            }}
          >
            {t.title}
          </span>
        </div>
        <div className="truncate text-xs text-muted">{t.artists.join(", ")}</div>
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

/** `right`: at the right edge of the window, under the window's own buttons */
export function QueuePanel({ right }: { right?: boolean }) {
  const queue = usePlayer((s) => s.queue);
  const index = usePlayer((s) => s.index);
  const context = usePlayer((s) => s.context);
  const move = usePlayer((s) => s.move);
  const rotation = usePlayer((s) => s.shuffle && s.repeat === "all");
  const { queueWidth, setQueueWidth, setQueueOpen } = useUI();
  const narrow = useNarrowWindow(1180);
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

  const left = queue.length - index - 1;
  return (
    <aside
      style={{ width: narrow ? Math.min(queueWidth, 260) : queueWidth }}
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
            {context ? `Из: ${context.name}` : "Пусто"}
            {queue.length > 0 && (rotation ? " · по кругу, недавние реже" : ` · далее ${left}`)}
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
      </div>
      <div data-resize onPointerDown={startResize} className={`absolute inset-y-0 w-2 ${right ? "-left-1" : "-right-1"} cursor-col-resize hover:bg-accent/30`} />
    </aside>
  );
}
