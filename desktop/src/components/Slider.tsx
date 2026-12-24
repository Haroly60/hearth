// Thin Spotify-like slider. The look (track, fill, thumb) is drawn with plain divs and the native
// <input type="range"> sits on top, invisible, only for pointer/keyboard input. Styling the native
// range directly broke under interface zoom / fractional Windows scaling (125 %, 150 %): Chromium
// rounds the 4 px track and the 12 px thumb separately, so the thumb sat off the track and the fill
// ended a few px away from it. Here fill and thumb share one percentage of one box.
import type React from "react";

export function Slider({
  value,
  min = 0,
  max = 1,
  step = 0.01,
  onChange,
  onCommit,
  className = "",
  light,
  title,
  onWheel,
  onDoubleClick,
  label,
  glide,
}: {
  value: number;
  min?: number;
  max?: number;
  step?: number;
  onChange: (v: number) => void;
  /** pointer released / key released (e.g. seek only once the drag ends) */
  onCommit?: () => void;
  className?: string;
  /** on a dark/photo background (now playing): white fill instead of the theme colours */
  light?: boolean;
  title?: string;
  onWheel?: React.WheelEventHandler;
  onDoubleClick?: React.MouseEventHandler;
  /** its name for screen readers, where no `title` says it */
  label?: string;
  /** moved by the app, not by the hand: it travels there in sight, with the thumb shown */
  glide?: boolean;
}) {
  const pct = max > min ? Math.max(0, Math.min(100, ((value - min) / (max - min)) * 100)) : 0;
  return (
    <div className={`hslider group/slider relative h-4 ${light ? "hslider-light" : ""} ${glide ? "hslider-glide" : ""} ${className}`} title={title}>
      <div className="hslider-track pointer-events-none absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 overflow-hidden rounded-full">
        <div className="hslider-fill h-full rounded-full" style={{ width: `${pct}%` }} />
      </div>
      <div className="hslider-thumb pointer-events-none absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full" style={{ left: `${pct}%` }} />
      <input
        type="range"
        className="hslider-input absolute inset-0 m-0 h-full w-full cursor-pointer opacity-0"
        min={min}
        max={max}
        step={step}
        value={value}
        aria-label={label}
        onChange={(e) => onChange(Number(e.target.value))}
        onPointerUp={onCommit}
        onKeyUp={onCommit}
        onWheel={onWheel}
        onDoubleClick={onDoubleClick}
      />
    </div>
  );
}
