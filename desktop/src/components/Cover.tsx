import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { api, artistPhotoUrl, coverUrl } from "../lib/api";
import { nameKey } from "../lib/format";
import { Logo } from "./Logo";

/** Which artist photos may be asked for: all (setting on) or only those already on disk (uploaded). */
export function useArtistPhotos() {
  // photos come in the background (owner 2026-12-21): while some are being looked for, ask again for what is new
  const { data } = useQuery({
    queryKey: ["artist-photos"],
    queryFn: api.artistPhotos,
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
  const [err, setErr] = useState(false);
  const [photoErr, setPhotoErr] = useState<string | null>(null);
  const photos = useArtistPhotos();
  const style = px ? { width: px, height: px } : undefined;
  const url =
    artist && photos && (photos.enabled || photos.have.includes(nameKey(artist)))
      ? artistPhotoUrl(artist, `${photos.have.length}${photos.source ?? ""}`) // another source: another picture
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
      onError={() => setErr(true)}
      className={`${rounded} ${className} aspect-square shrink-0 object-cover`}
      alt=""
    />
  );
}
