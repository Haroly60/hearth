// Page position memory (owner 2026-12-06): artist page → scrolled → an album → back = the same place.
// Kept for `pageMemorySec` after leaving the page (Настройки → «Память страниц», step 30 s); the search query
// is forgotten after the same time. Off = every page opens at the top and the search starts empty.
import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";

import { type Route, useUI } from "./nav";

const pos = new Map<string, { top: number; at: number }>();
const key = (r: Route) => JSON.stringify(r);

/** still remembered: memory on and left at most pageMemorySec ago */
export function fresh(at: number | null | undefined): boolean {
  const { pageMemory, pageMemorySec } = useUI.getState();
  return pageMemory && at != null && Date.now() - at <= pageMemorySec * 1000;
}

/** <main>'s scroll per route: saved when the route is left, restored on return while fresh */
export function useScrollMemory(main: RefObject<HTMLElement | null>, route: Route) {
  const last = useRef(0);
  useEffect(() => {
    const m = main.current;
    if (!m) return;
    const h = () => (last.current = m.scrollTop);
    m.addEventListener("scroll", h, { passive: true });
    return () => m.removeEventListener("scroll", h);
  }, [main]);

  useLayoutEffect(() => {
    const m = main.current;
    const k = key(route);
    const saved = pos.get(k);
    let raf = 0;
    let stop = false;
    if (m && saved && fresh(saved.at) && saved.top > 0) {
      // the page may still be loading (queries, virtual lists): keep trying until it is tall enough, ≤ 2 s,
      // and give up as soon as the user scrolls himself
      const until = performance.now() + 2000;
      const quit = () => (stop = true);
      m.addEventListener("wheel", quit, { once: true, passive: true });
      m.addEventListener("pointerdown", quit, { once: true });
      const step = () => {
        if (stop) return;
        m.scrollTop = saved.top;
        last.current = m.scrollTop;
        if (Math.abs(m.scrollTop - saved.top) > 2 && performance.now() < until) raf = requestAnimationFrame(step);
      };
      step();
    } else if (m) {
      m.scrollTo({ top: 0 });
      last.current = 0;
    }
    return () => {
      stop = true;
      cancelAnimationFrame(raf);
      pos.set(k, { top: last.current, at: Date.now() });
    };
  }, [main, route]);
}
