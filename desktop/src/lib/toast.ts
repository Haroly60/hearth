// A short note at the bottom with one action («Альбом скрыт · Вернуть», owner 2026-12-06). One at a time.
// Owner 2026-12-22: the notes were annoying — quiet look, gone sooner, but never from under the pointer.
import { create } from "zustand";

interface Toast {
  id: number;
  text: string;
  action?: { label: string; run: () => void };
}

let timer: ReturnType<typeof setTimeout> | null = null;
const PLAIN_MS = 4500;
const ACTION_MS = 7000; // something to press: time to read and to get there
const AFTER_HOVER_MS = 2000;

interface Toasts {
  toast: Toast | null;
  show(t: Omit<Toast, "id">, ms?: number): void;
  hide(): void;
  /** the pointer is over it: it waits; `false` = gone a moment later */
  hold(on: boolean): void;
}

let last = 0;
let ends = 0;
export const useToast = create<Toasts>((set) => {
  const stop = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  const hideIn = (ms: number) => {
    stop();
    ends = Date.now() + ms;
    timer = setTimeout(() => set({ toast: null }), ms);
  };
  return {
    toast: null,
    show(t, ms = t.action ? ACTION_MS : PLAIN_MS) {
      last = Math.max(last + 1, Date.now());
      set({ toast: { ...t, id: last } });
      hideIn(ms);
    },
    hide() {
      stop();
      set({ toast: null });
    },
    hold(on) {
      if (on) stop();
      else hideIn(Math.max(AFTER_HOVER_MS, ends - Date.now()));
    },
  };
});
