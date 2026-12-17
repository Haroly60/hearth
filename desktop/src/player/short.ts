import type { Track } from "../lib/api";
import type { PlayContext } from "./store";

/** Where shuffling leaves out skits and intros (owner 2026-12-17). An album or a playlist is a chosen order: it plays whole. */
const TRIM: ReadonlySet<PlayContext["source"]> = new Set(["library", "artist"]);

/** Same words as Core engine.SKIT. Length alone cut real songs (WENARO «27mix» runs 50–90 s a track), a word alone
 * too (Lxner «рядом (Outro)», drowsyy «outro» are full songs): a skit is both — the word and under 1.5 min. */
const SKIT = /(?<![\p{L}\p{N}])(скит|скиты|skit|интро|intro|оутро|аутро|outro|интерлюдия|интерлюдии|interlude|вступление)(?![\p{L}\p{N}])/iu;
export const SKIT_MAX_MS = 90_000;

export function isSkit(t: Pick<Track, "title" | "duration_ms">): boolean {
  return t.duration_ms > 0 && t.duration_ms < SKIT_MAX_MS && SKIT.test(t.title);
}

/** `tracks` without skits — in a shuffled Library / artist only, with the setting on; `keep` (the chosen one) stays.
 * Nothing is left out when all of them are skits. */
export function withoutSkits(tracks: Track[], ctx: PlayContext | null, on: boolean, keep?: Track | null): Track[] {
  if (!on || !ctx || !TRIM.has(ctx.source)) return tracks;
  const out = tracks.filter((t) => t === keep || !isSkit(t));
  return out.length > (keep ? 1 : 0) ? out : tracks;
}
