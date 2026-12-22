import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { api, artistPhotoUrl, coverUrl } from "../lib/api";
import { keep, kept } from "../lib/kept";
import { nameKey } from "../lib/format";
import { Logo } from "./Logo";

/** Which artist photos may be asked for: all (setting on) or only those already on disk (uploaded). */
export function useArtistPhotos() {
  // photos come in the background (owner 2026-12-21): while some are being looked for, ask again for what is new
  const { data } = useQuery({
    queryKey: ["artist-photos"],
    queryFn: async () => {
      const d = await api.artistPhotos();
      keep("photos", "index", d, 1);
      return d;
    },
    // the last list at once (a start showed covers first, then swapped in the photos), asked again right away
    initialData: () => kept<Awaited<ReturnType<typeof api.artistPhotos>>>("photos", "index"),
    initialDataUpdatedAt: 0,
    staleTime: 5 * 60_000,
    refetchInterval: (q) => (q.state.data?.pending ? 4000 : false),
  });
  return data;
}

export function Cover({
  hash,
  size = 48,
  px,
  className = "",
  rounded = "rounded-md",
  artist,
}: {
  hash: string | null | undefined;
  /** an artist avatar: their photo when there is one, the cover otherwise */
  artist?: string;
  size?: number; // requested thumbnail size
  px?: number; // rendered size; omit to fill parent
  className?: string;
  rounded?: string;
}) {
  // the address that failed, not «failed»: the player bar keeps one Cover from track to track, and one miss (a
  // cover not there yet) left every next track without its cover (owner 2026-12-22)
  const [errSrc, setErrSrc] = useState<string | null>(null);
  const [photoErr, setPhotoErr] = useState<string | null>(null);
  const photos = useArtistPhotos();
  const style = px ? { width: px, height: px } : undefined;
  const url =
    artist && photos && (photos.enabled || photos.have.includes(nameKey(artist)))
      ? // the photo's own time: cached by the window until that photo changes; not there yet: unversioned
        artistPhotoUrl(artist, photos.ver ? (photos.ver[nameKey(artist)] ?? 0) : `${photos.have.length}${photos.source ?? ""}`)
      : null;
  const photo = url !== photoErr ? url : null; // not there yet: asked again once `have` grows (another url)
  if (photo)
    return (
      <img
        src={photo}
        style={style}
        loading="lazy"
        decoding="async"
        draggable={false}
        onError={() => setPhotoErr(url)}
        className={`${rounded} ${className} aspect-square shrink-0 object-cover`}
        alt=""
      />
    );
  const src = coverUrl(hash, size);
  const err = !!src && src === errSrc;
  if (!src || err)
    return (
      <div
        style={style}
        className={`${rounded} ${className} flex aspect-square shrink-0 items-center justify-center bg-surface-3 text-faint`}
      >
        {/* no cover: the app mark in the placeholder's own grey */}
        {px ? <Logo tone="placeholder" size={Math.max(14, Math.round(px * 0.62))} /> : <Logo tone="placeholder" fit className="h-[62%] w-[62%]" />}
      </div>
    );
  return (
    <img
      src={src}
      style={style}
      loading="lazy"
      decoding="async"
      draggable={false}
      onError={() => setErrSrc(src)}
      className={`${rounded} ${className} aspect-square shrink-0 object-cover`}
      alt=""
    />
  );
}
