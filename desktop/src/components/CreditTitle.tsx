// A track's title and artists as the «Фиты и продюсеры» setting shows them (lib/credits.ts).
import { useMemo } from "react";
import { albumTitle, splitCredits, type Credits } from "../lib/credits";
import { useUI } from "../lib/nav";

/** title / artists / producers to show; the stored track is not changed */
export function useCredits(t: { title: string; artists: string[]; isrc?: string | null }): Credits {
  const mode = useUI((u) => u.credits);
  return useMemo(
    () => (mode === "asis" ? { title: t.title, artists: t.artists, prod: [] } : splitCredits(t.title, t.artists, !!t.isrc)),
    [mode, t.title, t.artists, t.isrc],
  );
}

/** the title, then «prod. …» pale after it when the setting says so. A link around it uses `title-link`, not
 * hover:underline: only the title is underlined, «prod.» is not (owner 2026-12-22) — a click on it still opens */
export function CreditTitle({ c }: { c: Credits }) {
  const mode = useUI((u) => u.credits);
  return (
    <>
      <span className="credit-title">{c.title}</span>
      {mode === "dim" && c.prod.length > 0 && <span className="font-normal text-faint"> · prod. {c.prod.join(", ")}</span>}
    </>
  );
}

/** an album's title without credits and « - Single» (unless the setting says «Как в релизе») */
export function useAlbumTitle(): (title: string) => string {
  const mode = useUI((u) => u.credits);
  return (title: string) => (mode === "asis" ? title : albumTitle(title));
}
