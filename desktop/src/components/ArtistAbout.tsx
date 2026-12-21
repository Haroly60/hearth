// «Об исполнителе» (owner 2026-12-21): Genius's description and the artist's links, folded to one line under the
// header; one click unfolds it. Nothing at all when Genius has no such artist.
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../lib/api";
import { IChevron } from "./icons";

export const useArtistAbout = (name: string) =>
  useQuery({ queryKey: ["artist-about", name], queryFn: () => api.artistAbout(name), staleTime: 24 * 3_600_000, retry: false });

// the window opens only https links in the browser (electron/main.ts); Genius keeps some as http
const https = (u: string) => u.replace(/^http:\/\//, "https://");

export function ArtistAbout({ name }: { name: string }) {
  const { data } = useArtistAbout(name);
  const [open, setOpen] = useState(false);
  if (!data || (!data.bio.length && !data.links.length)) return null;
  return (
    <section className="px-6 pb-4">
      <button
        className="group flex w-full max-w-4xl min-w-0 items-baseline gap-2 text-left text-sm"
        onClick={() => setOpen(!open)}
        title={open ? "Свернуть" : "Развернуть описание"}
      >
        <IChevron dir={open ? "down" : "right"} size={12} className="shrink-0 self-center text-muted group-hover:text-fg" />
        <span className="shrink-0 font-medium group-hover:underline">Об исполнителе</span>
        {!open && data.bio[0] && <span className="min-w-0 truncate text-muted">{data.bio[0]}</span>}
      </button>
      {open && (
        <div className="mt-2 max-w-3xl space-y-2 pl-5 text-sm leading-relaxed text-fg/90">
          {data.bio.map((p, i) => (
            <p key={i} className="whitespace-pre-line">
              {p}
            </p>
          ))}
          <div className="flex flex-wrap items-center gap-1.5 pt-1 text-xs">
            {data.links.map((l) => (
              <a key={l.url} href={https(l.url)} target="_blank" rel="noreferrer" className="rounded-full bg-surface-2 px-2.5 py-1 text-muted hover:bg-surface-3 hover:text-fg">
                {l.label}
              </a>
            ))}
            <a href={https(data.url)} target="_blank" rel="noreferrer" className="px-1 text-faint hover:text-fg hover:underline">
              Genius ↗
            </a>
          </div>
        </div>
      )}
    </section>
  );
}
