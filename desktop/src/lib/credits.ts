// «feat.» and «prod.» out of the title, for the eye only (owner 2026-12-21). The stored title stays as the store
// has it: search, lyrics (LRCLIB matches the title strictly), version checks and duplicates all read it whole.
//   «Паранойя (feat. marilyn) [prod. by branwen]» → «Паранойя», artists + marilyn, producers: branwen.
// Bracketed credits for every track (owner 2026-12-21: drowsyy «Паранойя (feat. marilyn) [prod. by branwen]», a
// SoundCloud track, kept its prod.); a bare «ft. X» at the very end only for tracks a catalog confirmed (an ISRC):
// in an upload's free text it may be anything.
import { nameKey } from "./format";

export type CreditsMode = "asis" | "dim" | "hide";

export interface Credits {
  title: string;
  /** the track's artists plus those named only in «feat.» */
  artists: string[];
  /** names after «prod.» */
  prod: string[];
}

const FEAT = /\s*[([]\s*(?:feat\.?|ft\.?|featuring|при уч\.?(?:астии)?)\s+([^)\]]+)[)\]]/gi;
const FEAT_TAIL = /\s+(?:feat\.?|ft\.)\s+(.+)$/i;
const PROD = /\s*[([]\s*prod(?:uced)?(?:\.\s*|\s+)(?:by\s+)?([^)\]]+)[)\]]/gi;
// «FUCK YEAH - prod. diklor» (owner 2026-12-25): after a dash to the end; with the dot or «by», a dash and a word may be a title
const PROD_TAIL = /\s+[-–—|]\s*prod(?:uced)?(?:\.\s*(?:by\s+)?|\s+by\s+)([^()[\]]+)$/i;
const SPLIT = /\s*(?:,|&|\s+x\s+|\s+и\s+|\s+and\s+)\s*/i;

const names = (s: string) => s.split(SPLIT).map((n) => n.trim()).filter(Boolean);

export function splitCredits(title: string, artists: string[], confirmed = true): Credits {
  const feat: string[] = [];
  const prod: string[] = [];
  let t = title.replace(PROD, (_, who: string) => (prod.push(...names(who)), ""));
  t = t.replace(PROD_TAIL, (_, who: string) => (prod.push(...names(who)), ""));
  t = t.replace(FEAT, (_, who: string) => (feat.push(...names(who)), ""));
  if (confirmed) t = t.replace(FEAT_TAIL, (_, who: string) => (feat.push(...names(who)), ""));
  t = t.trim();
  if (!t) return { title, artists, prod: [] }; // the whole title was a credit: leave it
  const have = new Set(artists.map(nameKey));
  const more = feat.filter((n) => !have.has(nameKey(n)) && (have.add(nameKey(n)), true));
  return { title: t, artists: [...artists, ...more], prod };
}

/** an album's title: the same credits off, and the iTunes « - Single» / « - EP» tail */
export function albumTitle(title: string): string {
  const t = splitCredits(title, []).title.replace(/\s+-\s+(?:Single|EP)$/i, "").trim();
  return t || title;
}

/** names in the title's «(feat. …)» */
export function featNames(title: string): string[] {
  const out: string[] = [];
  for (const m of title.matchAll(FEAT)) out.push(...names(m[1]));
  const tail = title.match(FEAT_TAIL);
  if (tail) out.push(...names(tail[1]));
  return out;
}

/** Whose release a library album is, from one artist's page (owner 2026-12-21: the joint single «Sakura» of Lxner &
 * Shiny Ruby was «Также звучит на» at Shiny Ruby). `here`: the album's library tracks with this artist on them.
 * Own: the album's artist; or the artist is on every one of its tracks, not as «feat.» (a whole album only: two tracks
 * of twelve may be just the two with the guest). `with`: the others on every one of those tracks — a joint release. */
export function releaseRole(
  album: { artists: string[]; track_count: number },
  here: { title: string; artists: string[]; track_no?: number | null }[],
  key: string,
): { own: boolean; with: string[] } {
  const guestOn = (t: { title: string }) => featNames(t.title).some((n) => nameKey(n) === key);
  const lead = !album.artists.length || album.artists.some((x) => nameKey(x) === key);
  const whole = here.length > 0 && here.length === album.track_count && here.every((t) => (t.track_no ?? 1) <= album.track_count);
  const own = lead || (whole && !here.some(guestOn));
  if (!own || !here.length) return { own, with: [] };
  const counts = new Map<string, { name: string; n: number }>();
  for (const t of here) {
    const feat = new Set(featNames(t.title).map(nameKey));
    for (const a of new Set(t.artists)) {
      const k = nameKey(a);
      if (k === key || feat.has(k)) continue;
      counts.set(k, { name: counts.get(k)?.name ?? a, n: (counts.get(k)?.n ?? 0) + 1 });
    }
  }
  return { own, with: [...counts.values()].filter((c) => c.n === here.length).map((c) => c.name) };
}
