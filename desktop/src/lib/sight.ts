// Is it worth drawing? The window is shown, the element is scrolled into it, and the player screen («Сейчас играет»: it lies
// over the page, which stays mounted under it) does not cover it. 2026-12-24: the sphere drew on under a visualizer.
import { usePlayer } from "../player/store";
import { useUI } from "./nav";
import { onWindowShown, windowHidden } from "./shown";

/** the player screen is open (it shows nothing without a track) */
export const covered = () => {
  const p = usePlayer.getState();
  return useUI.getState().nowPlaying && !!p.queue[p.index];
};

/** Calls `on` with every change of «can be seen»; it starts as seen. Returns the unsubscribe. */
export function watchSight(el: Element, on: (seen: boolean) => void): () => void {
  let inView = true;
  let seen = true;
  const look = () => {
    const now = inView && !windowHidden() && !covered();
    if (now !== seen) on((seen = now));
  };
  const io = new IntersectionObserver((xs) => {
    inView = xs[xs.length - 1].isIntersecting;
    look();
  });
  io.observe(el);
  const offWindow = onWindowShown(look);
  const offUi = useUI.subscribe(look);
  const offPlayer = usePlayer.subscribe(look);
  look();
  return () => {
    io.disconnect();
    offWindow();
    offUi();
    offPlayer();
  };
}
