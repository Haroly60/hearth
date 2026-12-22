// «Об исполнителе» (owner 2026-12-21): Genius's description and the artist's links, in the header under the track
// count, folded to one line; one click unfolds it. Nothing at all when Genius has no such artist.
import { useQuery } from "@tanstack/react-query";
import { api, type ArtistAbout, type GeniusDown } from "../lib/api";
import { keep, kept } from "../lib/kept";
import { IChevron } from "./icons";

const isDown = (d: ArtistAbout | GeniusDown | null | undefined): d is GeniusDown => !!d && "down" in d;

// the last description this window showed per artist: a later «down» or empty answer does not take it away
// (owner 2026-12-22: better old than broken)
const lastGood = new Map<string, ArtistAbout>();

/** the description, or null; `down`: why Genius did not answer (asked again when it may: owner 2026-12-21, Windows) */
export function useArtistAbout(name: string): { data: ArtistAbout | null; down: GeniusDown | null } {
  const q = useQuery({
    queryKey: ["artist-about", name],
    queryFn: async () => {
      const d = await api.artistAbout(name);
      if (d && !isDown(d)) keep("about", name, d);
      return d;
    },
    // what was shown last time, at once (owner 2026-12-22: the description is on the device, yet it loaded every
    // time); asked again in the background
    initialData: () => kept<ArtistAbout>("about", name),
    initialDataUpdatedAt: 0,
    staleTime: 24 * 3_600_000,
    retry: false,
    refetchInterval: (q) => (isDown(q.state.data) ? Math.max(30, q.state.data.retry_in + 2) * 1000 : false),
  });
  const d = q.data;
  if (d && !isDown(d)) lastGood.set(name, d);
  else if (lastGood.has(name)) return { data: lastGood.get(name)!, down: null };
  return isDown(d) ? { data: null, down: d } : { data: d ?? null, down: null };
}

// the window opens only https links in the browser (electron/main.ts); Genius keeps some as http
const https = (u: string) => u.replace(/^http:\/\//, "https://");

/** «Об исполнителе ›» under the photo, the heading of `AboutBody` right below it (owner 2026-12-22: next to the
 *  name it stood far from its text) */
export function AboutLine({ name, open, onToggle }: { name: string; open: boolean; onToggle: () => void }) {
  const { data, down } = useArtistAbout(name);
  if (down)  // quiet, one line: said once, not a card (the page works without it)
    return (
      <div className="mt-5 text-xs text-faint" title={`Спросим снова через ${Math.max(1, Math.round(down.retry_in / 60))} мин`}>
        Об исполнителе: Genius {down.down}
        {/403|401/.test(down.down) && " · свой ключ Genius — в Настройках, «Поиск, тексты и фото»"}
      </div>
    );
  if (!data || (!data.bio.length && !data.links.length)) return null;
  return (
    <button
      className="group mt-5 flex min-w-0 items-baseline gap-2 text-left text-sm"
      onClick={onToggle}
      title={open ? "Свернуть" : "Развернуть описание"}
    >
      <span className="shrink-0 font-medium text-fg/90 group-hover:underline">Об исполнителе</span>
      <IChevron dir={open ? "down" : "right"} size={12} className="shrink-0 self-center text-muted group-hover:text-fg" />
    </button>
  );
}

/** the description and links under the photo and the name, the header's whole width. `folded`: only the first
 *  two lines, fading out — unfolding goes on from the same place (owner 2026-12-22: the start of the text stood
 *  next to the button and the whole text opened elsewhere, it jumped) */
export function AboutBody({ name, folded = false, onToggle }: { name: string; folded?: boolean; onToggle?: () => void }) {
  const { data } = useArtistAbout(name);
  if (!data) return null;
  // a click on the text unfolds / folds it (owner 2026-12-21); selecting a piece of it does not
  const toggle = () => {
    if (!window.getSelection()?.toString()) onToggle?.();
  };
  const hint = onToggle ? (folded ? "Развернуть описание" : "Свернуть") : undefined;
  const paras = folded ? data.bio.slice(0, 1) : data.bio;
  if (folded && !paras.length) return null;
  return (
    // rhythm (owner 2026-12-22: the lines «did not go together»): lines in a paragraph close (1.5), paragraphs a clear
    // step apart (12 px) — before, the gap inside a paragraph was as big as between them
    <div className="mt-2 max-w-4xl space-y-3 text-sm leading-normal text-fg/90">
      {paras.map((p, i) => (
        <p
          key={i}
          className={`whitespace-pre-line ${onToggle ? "cursor-pointer" : ""} ${folded ? "line-clamp-2 text-fg/75 [mask-image:linear-gradient(to_bottom,black_45%,transparent)]" : ""}`}
          onClick={toggle}
          title={hint}
        >
          {p}
        </p>
      ))}
      {!folded && (
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          {data.links.map((l) => (
            <a key={l.url} href={https(l.url)} target="_blank" rel="noreferrer" className="rounded-full bg-surface-2/80 px-2.5 py-1 text-muted hover:bg-surface-3 hover:text-fg">
              {l.label}
            </a>
          ))}
          <a href={https(data.url)} target="_blank" rel="noreferrer" className="px-1 text-faint hover:text-fg hover:underline">
            Genius ↗
          </a>
        </div>
      )}
    </div>
  );
}
