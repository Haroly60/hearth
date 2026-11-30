import { useState } from "react";

import { coverUrl } from "../lib/api";
import { IMusic } from "./icons";

export function Cover({
  hash,
  size = 48,
  px,
  className = "",
  rounded = "rounded-md",
}: {
  hash: string | null | undefined;
  size?: number; // requested thumbnail size
  px?: number; // rendered size; omit to fill parent
  className?: string;
  rounded?: string;
}) {
  const [err, setErr] = useState(false);
  const style = px ? { width: px, height: px } : undefined;
  const src = coverUrl(hash, size);
  if (!src || err)
    return (
      <div
        style={style}
        className={`${rounded} ${className} flex aspect-square shrink-0 items-center justify-center bg-surface-3 text-faint`}
      >
        <IMusic size={Math.max(14, (px ?? size) / 3)} />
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
