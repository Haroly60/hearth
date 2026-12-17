import type { Track } from "../lib/api";
import type { PlayContext } from "./store";

/** Where shuffling leaves out the short tracks (owner 2026-12-17: intros and skits in a shuffled library). An album
 * or a playlist is a chosen order: it plays whole. */
const TRIM_SHORT: ReadonlySet<PlayContext["source"]> = new Set(["library", "artist"]);

/** `tracks` without the ones shorter than `sec` — in a shuffled Library / artist only; `keep` (the chosen one) stays.
 * Nothing is left out when all of them are short. */
export function withoutShort(tracks: Track[], ctx: PlayContext | null, sec: number, keep?: Track | null): Track[] {
  if (!sec || !ctx || !TRIM_SHORT.has(ctx.source)) return tracks;
  const min = sec * 1000;
  const out = tracks.filter((t) => t === keep || !(t.duration_ms > 0 && t.duration_ms < min));
  return out.length > (keep ? 1 : 0) ? out : tracks;
}
