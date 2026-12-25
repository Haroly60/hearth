// A release's cover by its address (Deezer, SoundCloud), not a library hash. On the day of a release there may be no picture yet, or the artist
// changes it and the old address dies: then the address of now is asked for (owner 2026-12-25, dekma «SAME AS ME»).
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { api, type DzAlbumCard } from "../lib/api";
import { Logo } from "./Logo";

/** Deezer's grey picture for «no cover yet» */
const real = (u: string | null | undefined) => (u && !u.includes("/cover//") ? u : null);

export function ReleaseArt({ a, big }: { a: Pick<DzAlbumCard, "deezer_id" | "source" | "cover" | "cover_small">; big?: boolean }) {
  const [dead, setDead] = useState<string[]>([]);
  const good = (l: (string | null | undefined)[]) => l.map(real).find((u) => u && !dead.includes(u)) ?? null;
  const own = good(big ? [a.cover, a.cover_small] : [a.cover_small, a.cover]);
  const known = a.source !== "shared" && !!a.deezer_id;
  const { data } = useQuery({
    queryKey: ["release-cover", a.source ?? "deezer", a.deezer_id],
    queryFn: () => api.releaseCover(a.deezer_id, a.source === "soundcloud"),
    enabled: !own && known,
    staleTime: 300_000,
  });
  const src = own ?? good(big ? [data?.cover, data?.cover_small] : [data?.cover_small, data?.cover]);
  if (!src)
    return (
      <div className="flex aspect-square w-full items-center justify-center rounded-[4px] bg-surface-2 text-faint">
        <Logo tone="placeholder" fit className="h-[55%] w-[55%]" />
      </div>
    );
  return <img src={src} alt="" loading={big ? undefined : "lazy"} onError={() => setDead((d) => [...d, src])} className="aspect-square w-full rounded-[4px] object-cover" />;
}
