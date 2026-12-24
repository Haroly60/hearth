// Is the window on the screen at all? With backgroundThrottling off (the player's timers must stay exact) Chromium calls a
// minimised window visible and lets it draw, so on Windows and macOS the main process says it (electron/main.ts). On Linux
// the compositor stops the frames by itself.
let shown = true;
const subs = new Set<() => void>();
const tell = () => subs.forEach((f) => f());

if (typeof window !== "undefined" && typeof document !== "undefined") {
  window.hearth?.onShown?.((v) => {
    if (v === shown) return;
    shown = v;
    tell();
  });
  document.addEventListener("visibilitychange", tell);
}

export const windowHidden = () => !shown || document.hidden;

/** Calls `f` when the window is minimised / hidden or back. Returns the unsubscribe. */
export function onWindowShown(f: () => void): () => void {
  subs.add(f);
  return () => void subs.delete(f);
}
