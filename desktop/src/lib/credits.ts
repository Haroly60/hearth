// «feat.» and «prod.» out of the title, for the eye only (owner 2026-12-21). The stored title stays as the store
// has it: search, lyrics (LRCLIB matches the title strictly), version checks and duplicates all read it whole.
//   «Паранойя (feat. marilyn) [prod. by branwen]» → «Паранойя», artists + marilyn, producers: branwen.
// Only bracketed credits (and a bare «ft. X» at the very end), only for tracks a catalog confirmed (an ISRC):
// a YouTube / SoundCloud title is free text and stays as uploaded (owner: «не добавлять у релизов с ютуба и sc»).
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
const PROD = /\s*[([]\s*prod(?:uced)?\.?(?:\s+by)?\s+([^)\]]+)[)\]]/gi;
const SPLIT = /\s*(?:,|&|\s+x\s+|\s+и\s+|\s+and\s+)\s*/i;

const names = (s: string) => s.split(SPLIT).map((n) => n.trim()).filter(Boolean);

export function splitCredits(title: string, artists: string[], confirmed = true): Credits {
  if (!confirmed) return { title, artists, prod: [] };
  const feat: string[] = [];
  const prod: string[] = [];
  let t = title.replace(PROD, (_, who: string) => (prod.push(...names(who)), ""));
  t = t.replace(FEAT, (_, who: string) => (feat.push(...names(who)), ""));
  t = t.replace(FEAT_TAIL, (_, who: string) => (feat.push(...names(who)), ""));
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
