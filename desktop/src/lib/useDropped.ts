import { useEffect, useState } from "react";

/** A list whose rows are dragged. The drop is shown in the very render in which the dragging ends: the query cache tells its new order a moment
 * later, and for that moment the rows stood in the old order and slid from there (owner 2026-12-25: a jump on every drop).
 * Held until the list itself comes in another order. */
export function useDropped<T>(list: T[], key: (x: T) => string): [T[], (next: T[]) => void] {
  const [held, setHeld] = useState<{ over: string; keys: string[] } | null>(null);
  const order = () => list.map(key).join("\n");
  const stale = !!held && held.over !== order();
  useEffect(() => {
    if (stale) setHeld(null);
  }, [stale]);
  const drop = (next: T[]) => setHeld({ over: order(), keys: next.map(key) });
  if (!held || stale) return [list, drop];
  const by = new Map(list.map((x) => [key(x), x]));
  return [held.keys.map((k) => by.get(k)!), drop];
}
