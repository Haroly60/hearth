// Selecting and dragging rows of a track list (components/TrackList.tsx): what is picked, where a drop lands.
import type { PlaylistItem, Track } from "./api";

/** A playlist may hold the same track twice: there a row is its item. */
export const keyOf = (t: Track) => (t as PlaylistItem).item_id ?? t.id;

/** Ctrl + click turns one row on / off; with an anchor (Shift + click) everything between joins the selection. */
export function pickRows(keys: string[], sel: ReadonlySet<string>, key: string, anchor: string | null): Set<string> {
  const out = new Set(sel);
  const a = anchor === null ? -1 : keys.indexOf(anchor);
  const b = keys.indexOf(key);
  if (a >= 0 && b >= 0) for (const k of keys.slice(Math.min(a, b), Math.max(a, b) + 1)) out.add(k);
  else if (!out.delete(key)) out.add(key);
  return out;
}

/** The row the moved ones go after (null = on top; undefined = nothing changes) when `active` is dropped on `over`. */
export function dropAfter(keys: string[], moving: string[], active: string, over: string): string | null | undefined {
  const m = new Set(moving);
  if (m.has(over)) return undefined;
  const to = keys.indexOf(over);
  const from = keys.indexOf(active);
  if (to < 0 || from < 0) return undefined;
  if (from < to) return over; // dragged down: the row under the pointer moves up
  for (let i = to - 1; i >= 0; i--) if (!m.has(keys[i])) return keys[i];
  return null;
}

/** The list with `moving` put after `after` (shown at once, before Core answers). */
export function moved<T>(list: T[], key: (x: T) => string, moving: string[], after: string | null): T[] {
  const m = new Set(moving);
  const by = new Map(list.map((x) => [key(x), x]));
  const rest = list.filter((x) => !m.has(key(x)));
  const at = after === null ? 0 : rest.findIndex((x) => key(x) === after) + 1;
  return [...rest.slice(0, at), ...moving.flatMap((k) => by.get(k) ?? []), ...rest.slice(at)];
}
