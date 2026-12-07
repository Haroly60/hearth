// «Сейчас играет»: a slowly turning record with the cover inside (owner, 2026-12-02).
// All motion is compositor-only: the spin is a CSS animation (paused with the track), the bass pulse is a
// transform the visualizer's frame loop writes into `pulseRef` — no canvas repaint, no layout.
import type { Ref } from "react";

import { coverUrl } from "../../lib/api";
import type { VizCover } from "../../lib/nav";
import { Logo } from "../Logo";

export function Disk({
  cover,
  size,
  playing,
  accent,
  pulseRef,
  shape,
}: {
  cover: string | null;
  /** diameter, css px */
  size: number;
  playing: boolean;
  /** ring colour: the cover accent, or the theme accent without a cover */
  accent: string;
  pulseRef?: Ref<HTMLDivElement>;
  /** not a record: just the cover, round or square (same ring and bass pulse) */
  shape: VizCover;
}) {
  const src = coverUrl(cover, 640);
  const round = shape === "square" ? "rounded-[12px]" : "rounded-full";
  if (shape !== "disk")
    return (
      <div ref={pulseRef} className="relative will-change-transform" style={{ width: size, height: size }}>
        <div className={`absolute -inset-[6px] ${shape === "square" ? "rounded-[17px]" : round}`} style={{ boxShadow: `0 0 0 1.5px color-mix(in srgb, ${accent} 67%, transparent), 0 0 28px color-mix(in srgb, ${accent} 33%, transparent)` }} />
        <div className={`absolute inset-0 overflow-hidden ${round}`} style={{ boxShadow: "0 20px 60px rgba(0,0,0,0.55)" }}>
          {src ? (
            <img src={src} alt="" draggable={false} className="h-full w-full object-cover" />
          ) : (
            <div className="flex h-full w-full items-center justify-center bg-surface-3 text-faint">
              <Logo tone="placeholder" size={Math.round(size * 0.37)} />
            </div>
          )}
        </div>
      </div>
    );
  const label = Math.round(size * 0.6); // the cover takes ~60 % of the diameter, the rest is grooves
  return (
    <div ref={pulseRef} className="relative will-change-transform" style={{ width: size, height: size }}>
      {/* thin accent ring */}
      <div className="absolute -inset-[6px] rounded-full" style={{ boxShadow: `0 0 0 1.5px color-mix(in srgb, ${accent} 67%, transparent), 0 0 28px color-mix(in srgb, ${accent} 33%, transparent)` }} />
      {/* the record: turns; paused = frozen where it is */}
      <div
        className="disk-spin absolute inset-0 rounded-full"
        style={{
          animationPlayState: playing ? "running" : "paused",
          background: [
            // fine grooves
            "repeating-radial-gradient(circle at 50% 50%, rgba(255,255,255,0.035) 0 1px, transparent 1px 3px)",
            "radial-gradient(circle at 50% 50%, #1b1b1f 0%, #0d0d10 70%, #08080a 100%)",
          ].join(", "),
          boxShadow: "0 20px 60px rgba(0,0,0,0.55)",
        }}
      >
        <div className="absolute overflow-hidden rounded-full" style={{ width: label, height: label, left: (size - label) / 2, top: (size - label) / 2 }}>
          {src ? (
            <img src={src} alt="" draggable={false} className="h-full w-full object-cover" />
          ) : (
            // no cover: the app mark in grey on the placeholder grey (the flame takes the theme accent ring)
            <div className="flex h-full w-full items-center justify-center bg-surface-3 text-faint">
              <Logo tone="placeholder" size={Math.round(label * 0.62)} />
            </div>
          )}
        </div>
        {/* spindle hole */}
        <div
          className="absolute rounded-full bg-[#08080a]"
          style={{ width: size * 0.035, height: size * 0.035, left: size / 2 - size * 0.0175, top: size / 2 - size * 0.0175, boxShadow: "inset 0 0 0 1px rgba(255,255,255,0.12)" }}
        />
      </div>
      {/* soft highlight: does not turn (light comes from the room, not the record) */}
      <div
        className="pointer-events-none absolute inset-0 rounded-full"
        style={{
          background:
            "conic-gradient(from 300deg at 50% 50%, transparent 0deg, rgba(255,255,255,0.07) 25deg, transparent 60deg, transparent 180deg, rgba(255,255,255,0.05) 205deg, transparent 240deg)",
        }}
      />
    </div>
  );
}
