// One block of cards in any of the layout views (owner 2026-12-06): «Лента» (a row that scrolls sideways, like
// «Новые релизы»), «Сетка» (N rows, «Показать все» opens the rest in place — the same cards), «Список» (compact
// rows) and «Рейтинг» (place, cover, metric — like the top artists). Used by the Home widgets.
import { useEffect, useRef, useState } from "react";

import { Card, PLAY_HINT, ScrollRow, SectionTitle } from "../pages/common";
import { Cover } from "./Cover";
import { IPlay } from "./icons";

export interface ShelfItem {
  key: string;
  cover: string | null;
  title: string;
  sub?: string;
  round?: boolean;
  /** an artist: their photo when there is one */
  artist?: string;
  /** «Рейтинг»: the number on the right (time, plays) */
  metric?: string;
  onClick: () => void;
  onPlay?: () => void;
  onMenu?: (e: React.MouseEvent) => void;
  /** a card of its own for «Лента» / «Сетка» (Deezer releases) */
  card?: React.ReactNode;
}

export type ShelfView = "row" | "grid" | "list" | "rank";

const CARD_MIN = 150; // the grid's card width (common.grid)
const GAP = 16;

/** how many cards fit in one grid row of this element */
function useColumns() {
  const ref = useRef<HTMLDivElement>(null);
  const [cols, setCols] = useState(6);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      const w = el.clientWidth - 48; // px-6
      setCols(Math.max(1, Math.floor((w + GAP) / (CARD_MIN + GAP))));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return { ref, cols };
}

function cardOf(it: ShelfItem) {
  return (
    it.card ?? (
      <Card cover={it.cover} title={it.title} sub={it.sub ?? ""} round={it.round} artist={it.artist} onClick={it.onClick} onPlay={it.onPlay} onMenu={it.onMenu} />
    )
  );
}

function ListRow({ it, rank }: { it: ShelfItem; rank?: number }) {
  return (
    <div onClick={it.onClick} onContextMenu={it.onMenu} className="group flex h-14 cursor-pointer items-center gap-3 rounded-sm px-2 hover:bg-surface-2">
      {rank !== undefined && (
        <span className={`font-display w-7 shrink-0 text-right text-lg font-semibold tabular-nums ${rank <= 3 ? "text-accent" : "text-muted"}`}>{rank}</span>
      )}
      <span className="relative shrink-0">
        <Cover hash={it.cover} size={96} px={44} rounded={it.round ? "rounded-full" : "rounded-[3px]"} artist={it.artist} />
        {it.onPlay && (
          <button
            onClick={(e) => {
              e.stopPropagation();
              it.onPlay!();
            }}
            title={it.onMenu ? PLAY_HINT : "Играть"}
            className={`absolute inset-0 flex items-center justify-center bg-black/55 text-white opacity-0 transition-opacity group-hover:opacity-100 ${
              it.round ? "rounded-full" : "rounded-[3px]"
            }`}
          >
            <IPlay size={16} />
          </button>
        )}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium">{it.title}</span>
        {it.sub && <span className="block truncate text-xs text-muted">{it.sub}</span>}
      </span>
      {it.metric && <span className="shrink-0 text-xs tabular-nums text-muted">{it.metric}</span>}
    </div>
  );
}

export function Shelf({
  title,
  aside,
  items,
  view,
  rows = 2,
  lead,
  empty,
  listLimit,
}: {
  title: string;
  aside?: string;
  items: ShelfItem[];
  view: ShelfView;
  /** «Сетка»: rows shown before «Показать все» */
  rows?: number;
  /** a card before the items in «Лента» / «Сетка» («Волна по новинкам») */
  lead?: React.ReactNode;
  /** shown instead of nothing when there are no items (else the block is hidden) */
  empty?: string;
  /** «Список» / «Рейтинг»: rows shown before «Показать все» (default: all) */
  listLimit?: number;
}) {
  const { ref, cols } = useColumns();
  const [open, setOpen] = useState(false);
  if (!items.length && !empty) return null;
  const cells = (lead ? 1 : 0) + items.length;
  const limit = rows * cols;
  const listed = view === "list" || view === "rank";
  const more = (view === "grid" && cells > limit) || (listed && !!listLimit && items.length > listLimit);
  const shown =
    view === "grid" && !open
      ? items.slice(0, Math.max(0, limit - (lead ? 1 : 0)))
      : listed && listLimit && !open
        ? items.slice(0, listLimit)
        : items;
  const toggle = more ? (
    <button onClick={() => setOpen(!open)} className="shrink-0 text-xs font-medium text-muted hover:text-fg hover:underline">
      {open ? "Свернуть" : `Показать все · ${items.length}`}
    </button>
  ) : null;
  return (
    <section ref={ref} className="mb-10">
      <SectionTitle
        aside={
          aside || toggle ? (
            <span className="flex items-baseline gap-3">
              {aside && <span className="min-w-0 truncate" title={aside}>{aside}</span>}
              {toggle}
            </span>
          ) : undefined
        }
      >
        {title}
      </SectionTitle>
      {!items.length && <p className="px-6 text-sm text-muted">{empty}</p>}
      {items.length > 0 && view === "row" && (
        <ScrollRow>
          {lead}
          {items.map((it) => (
            <div key={it.key} className="w-40 shrink-0 snap-start">
              {cardOf(it)}
            </div>
          ))}
        </ScrollRow>
      )}
      {items.length > 0 && view === "grid" && (
        <div className="grid gap-x-4 gap-y-6 px-6 @max-[700px]:px-4" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
          {lead && <div className="[&>*]:w-full">{lead}</div>}
          {shown.map((it) => (
            <div key={it.key} className="min-w-0">
              {cardOf(it)}
            </div>
          ))}
        </div>
      )}
      {items.length > 0 && (view === "list" || view === "rank") && (
        // two columns read top to bottom (a rating: 1–5 left, 6–10 right)
        <div className="columns-2 gap-x-6 px-4 @max-[900px]:columns-1 @max-[700px]:px-2">
          {shown.map((it, i) => (
            <div key={it.key} className="break-inside-avoid">
              <ListRow it={it} rank={view === "rank" ? i + 1 : undefined} />
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
