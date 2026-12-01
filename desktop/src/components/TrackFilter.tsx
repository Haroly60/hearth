// One «Фильтр» button → a small popover: text filter + sort by year / title / album / artist / date added.
// Clicking the active sort again reverses it. Used on artist, album, playlist and library pages.
import { useEffect, useMemo, useRef, useState } from "react";

import type { Track } from "../lib/api";
import { IX } from "./icons";

export type SortKey = "default" | "year" | "title" | "album" | "artist" | "added";

const LABELS: Record<Exclude<SortKey, "default">, string> = {
  added: "Дата добавления",
  year: "Год выхода",
  title: "Название",
  album: "Альбом",
  artist: "Исполнитель",
};
// first click: newest first for dates, A→Я for names
const DESC_FIRST: Partial<Record<SortKey, boolean>> = { added: true, year: true };

const cmp: Record<Exclude<SortKey, "default">, (a: Track, b: Track) => number> = {
  added: (a, b) => a.added_at - b.added_at,
  year: (a, b) => (a.year ?? 0) - (b.year ?? 0) || (a.album ?? "").localeCompare(b.album ?? "", "ru") || (a.track_no ?? 0) - (b.track_no ?? 0),
  title: (a, b) => a.title.localeCompare(b.title, "ru"),
  album: (a, b) => (a.album ?? "").localeCompare(b.album ?? "", "ru") || (a.track_no ?? 0) - (b.track_no ?? 0),
  artist: (a, b) => (a.artists[0] ?? "").localeCompare(b.artists[0] ?? "", "ru") || (a.album ?? "").localeCompare(b.album ?? "", "ru"),
};

const norm = (s: string) => s.toLowerCase().replace(/ё/g, "е");

export interface FilterState {
  text: string;
  sort: SortKey;
  desc: boolean;
}

export function useTrackFilter<T extends Track>(tracks: T[], initial: SortKey = "default") {
  const [st, setSt] = useState<FilterState>({ text: "", sort: initial, desc: !!DESC_FIRST[initial] });
  const list = useMemo(() => {
    const words = norm(st.text).split(/\s+/).filter(Boolean);
    let l = words.length
      ? tracks.filter((t) => {
          const hay = norm(`${t.title} ${t.artists.join(" ")} ${t.album ?? ""} ${t.year ?? ""}`);
          return words.every((w) => hay.includes(w));
        })
      : tracks;
    if (st.sort !== "default") {
      const c = cmp[st.sort];
      l = [...l].sort((a, b) => (st.desc ? -c(a, b) : c(a, b)));
    }
    return l;
  }, [tracks, st]);
  return { list, state: st, setState: setSt, active: !!st.text.trim() || st.sort !== initial };
}

export function FilterButton({
  state,
  setState,
  defaultLabel = "Как на странице",
  initial = "default",
  withText = true,
}: {
  state: FilterState;
  setState: (s: FilterState) => void;
  defaultLabel?: string;
  initial?: SortKey;
  withText?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", esc);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", esc);
    };
  }, [open]);
  const pick = (k: SortKey) =>
    setState(k === state.sort && k !== "default" ? { ...state, desc: !state.desc } : { ...state, sort: k, desc: !!DESC_FIRST[k] });
  const changed = state.sort !== initial || !!state.text.trim();
  const arrow = state.desc ? "↓" : "↑";
  return (
    <div ref={box} className="relative">
      <button
        onClick={() => setOpen(!open)}
        className={`flex items-center gap-1.5 rounded-full px-3 py-1.5 text-sm ${changed ? "bg-surface-3 text-fg" : "text-muted hover:text-fg"}`}
        title="Фильтр и сортировка"
      >
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
          <path d="M3 5h18M6 12h12M10 19h4" />
        </svg>
        {state.sort !== "default" ? `${LABELS[state.sort]} ${arrow}` : "Фильтр"}
        {state.text.trim() && <span className="max-w-24 truncate text-xs text-accent">«{state.text.trim()}»</span>}
      </button>
      {open && (
        <div className="absolute right-0 top-full z-30 mt-1 w-64 rounded-md border border-surface-3 bg-surface p-2 shadow-lg">
          {withText && (
            <div className="mb-2 flex items-center gap-1 rounded-sm bg-surface-2 px-2">
              <input
                autoFocus
                value={state.text}
                onChange={(e) => setState({ ...state, text: e.target.value })}
                placeholder="Название, исполнитель, альбом, год"
                className="min-w-0 flex-1 bg-transparent py-1.5 text-sm outline-none placeholder:text-faint"
              />
              {state.text && (
                <button className="text-faint hover:text-fg" onClick={() => setState({ ...state, text: "" })} title="Очистить">
                  <IX size={13} />
                </button>
              )}
            </div>
          )}
          <div className="px-1 pb-1 text-[11px] text-faint">Сортировка · ещё клик — наоборот</div>
          {(["default", "added", "year", "title", "album", "artist"] as SortKey[]).map((k) => (
            <button
              key={k}
              onClick={() => pick(k)}
              className={`flex w-full items-center justify-between rounded-sm px-2 py-1.5 text-left text-sm hover:bg-surface-2 ${
                state.sort === k ? "text-accent" : ""
              }`}
            >
              <span>{k === "default" ? defaultLabel : LABELS[k as Exclude<SortKey, "default">]}</span>
              {state.sort === k && k !== "default" && <span>{arrow}</span>}
            </button>
          ))}
          {changed && (
            <button
              onClick={() => setState({ text: "", sort: initial, desc: !!DESC_FIRST[initial] })}
              className="mt-1 w-full rounded-sm px-2 py-1.5 text-left text-xs text-muted hover:bg-surface-2 hover:text-fg"
            >
              Сбросить
            </button>
          )}
        </div>
      )}
    </div>
  );
}
