// The order of «Любимое» in the sidebar: as dragged by hand (Core keeps it: api/favorites.py), and before that in groups, as the
// filter buttons stand.
export interface FavRow {
  type: string;
  id: string;
}

/** `order`: the ids as dragged, [] = never. Something new comes in above the first of its kind. */
export function arrange<T extends FavRow>(items: T[], order: string[], rank: (type: string) => number): T[] {
  const at = new Map(order.map((id, i) => [id, i]));
  const out = items.filter((i) => at.has(i.id)).sort((a, b) => at.get(a.id)! - at.get(b.id)!);
  if (!out.length) return [...items].sort((a, b) => rank(a.type) - rank(b.type));
  for (const x of items.filter((i) => !at.has(i.id)).reverse()) {
    let k = out.findIndex((i) => i.type === x.type);
    if (k < 0) k = out.findIndex((i) => rank(i.type) > rank(x.type));
    out.splice(k < 0 ? out.length : k, 0, x);
  }
  return out;
}

/** The buttons were put in another order: the groups follow it again, each in its own order. */
export function regroup<T extends FavRow>(items: T[], rank: (type: string) => number): T[] {
  return [...items].sort((a, b) => rank(a.type) - rank(b.type));
}
