// Track orders that need more than a field compare (kept pure for tests).
import type { Track } from "./api";

/** «Сначала любимые» on the artist page: liked first, then by listens (most first, 0 last);
 * ties by title, then id, so the list does not jump around between renders. */
export function likedThenPlays<T extends Pick<Track, "id" | "title" | "liked">>(tracks: T[], plays: Map<string, number>): T[] {
  const n = (t: T) => plays.get(t.id) ?? 0;
  return [...tracks].sort(
    (a, b) =>
      Number(b.liked > 0) - Number(a.liked > 0) ||
      n(b) - n(a) ||
      a.title.localeCompare(b.title, "ru") ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}
