// «Фон из обложки» (style A, a layer under any visualizer): the cover is blurred ONCE per track on a 64 px
// canvas, kept as one small blob URL (≈2–5 KB, freed on the next track / on leaving the screen) and stretched
// over the screen with a slow drift — no per-frame blur, no canvas work while it shows.
import { useEffect, useRef, useState } from "react";

import { coverUrl } from "../../lib/api";
import { useMotion } from "../../lib/motion";
import { windowHidden } from "../../lib/shown";
import { driftAt } from "./drift";

interface Tex {
  url: string;
  /** average luminance / saturation of the cover, 0..1 */
  lum: number;
  sat: number;
}

const PX = 64;

const DRIFT_FPS = 12;

/** An endless CSS animation makes Chromium compose the whole window on every frame of the screen, over «Туман» (30 FPS) and the
 * lyrics too, for a few pixels a second of a blur (2026-12-24). Moved 12 times a second the eye cannot tell. */
function Drift({ url }: { url: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const still = useMotion((s) => s.still);
  useEffect(() => {
    if (still) return;
    const t0 = performance.now();
    const t = window.setInterval(() => {
      if (!windowHidden() && ref.current) ref.current.style.transform = driftAt(performance.now() - t0);
    }, 1000 / DRIFT_FPS);
    return () => window.clearInterval(t);
  }, [still]);
  return (
    <div
      ref={ref}
      className="absolute -inset-[10%] bg-cover bg-center will-change-transform"
      style={{ backgroundImage: `url(${url})`, transform: still ? undefined : driftAt(0) }}
    />
  );
}

async function blurred(hash: string): Promise<Tex | null> {
  const src = coverUrl(hash, PX);
  if (!src) return null;
  const img = new Image();
  img.crossOrigin = "anonymous";
  img.src = src;
  await img.decode();
  const c = document.createElement("canvas");
  c.width = c.height = PX;
  const g = c.getContext("2d", { willReadFrequently: true })!;
  g.filter = "blur(5px) saturate(1.2)";
  // draw a little larger so the blur has no transparent edge
  g.drawImage(img, -6, -6, PX + 12, PX + 12);
  const d = g.getImageData(0, 0, PX, PX).data;
  let lum = 0;
  let sat = 0;
  for (let i = 0; i < d.length; i += 4) {
    const r = d[i] / 255;
    const gg = d[i + 1] / 255;
    const b = d[i + 2] / 255;
    const mx = Math.max(r, gg, b);
    const mn = Math.min(r, gg, b);
    lum += 0.2126 * r + 0.7152 * gg + 0.0722 * b;
    sat += mx === 0 ? 0 : (mx - mn) / mx;
  }
  const n = d.length / 4;
  const blob = await new Promise<Blob | null>((res) => c.toBlob(res, "image/webp", 0.9));
  if (!blob) return null;
  return { url: URL.createObjectURL(blob), lum: lum / n, sat: sat / n };
}

export function CoverBackground({
  cover,
  on,
  strong,
  accent,
  themeAccent,
}: {
  cover: string | null;
  on: boolean;
  strong?: boolean;
  /** the cover's accent */
  accent: string;
  /** the theme's own accent: a white / grey cover has no colour of its own to tint with */
  themeAccent: string;
}) {
  const [tex, setTex] = useState<Tex | null>(null);

  useEffect(() => {
    if (!on || !cover) {
      setTex(null);
      return;
    }
    let alive = true;
    let made: Tex | null = null;
    blurred(cover)
      .then((t) => {
        made = t;
        if (alive) setTex(t);
        else if (t) URL.revokeObjectURL(t.url);
      })
      .catch(() => alive && setTex(null));
    return () => {
      alive = false;
      if (made) URL.revokeObjectURL(made.url); // ≤ 1 texture alive
    };
  }, [cover, on]);

  // darkening 50–58 % by the cover's brightness (+ a bit for karaoke). A white / grey cover would turn into
  // flat mid-grey: it is darkened to charcoal instead and washed with the theme accent
  const pale = !!tex && tex.lum > 0.55 && tex.sat < 0.2;
  const dark = !tex ? 0 : pale ? 0.8 : Math.min(0.64, 0.5 + 0.08 * tex.lum + (strong ? 0.06 : 0));
  return (
    <div className="absolute inset-0 overflow-hidden bg-bg">
      {tex ? (
        <>
          <Drift url={tex.url} />
          <div className="absolute inset-0" style={{ background: `rgba(0,0,0,${dark})` }} />
          {pale && (
            <div
              className="absolute inset-0"
              style={{ background: `radial-gradient(ellipse at 30% 45%, color-mix(in srgb, ${themeAccent} 22%, transparent) 0%, transparent 60%), radial-gradient(ellipse at 80% 70%, color-mix(in srgb, ${themeAccent} 12%, transparent) 0%, transparent 55%)` }}
            />
          )}
        </>
      ) : (
        // off / no cover: dark, with a faint glow of the accent
        <div className="absolute inset-0" style={{ background: `radial-gradient(ellipse at 50% 45%, color-mix(in srgb, ${accent} 15%, transparent) 0%, transparent 60%)` }} />
      )}
    </div>
  );
}
