// A short note at the bottom with one action («Альбом скрыт · Вернуть», owner 2026-12-06). One at a time.
// Owner 2026-12-22: the notes were annoying — quiet look, gone sooner, but never from under the pointer.
import { create } from "zustand";

import { host } from "../brain";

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

const runs = new Map<number, () => void>();
let last = 0;
let ends = 0;
export const useToast = create<Toasts>((set, get) => {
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
      if (host && t.action) runs.clear(), runs.set(last, t.action.run);
      set({ toast: { ...t, id: last } });
      host?.emit({ t: "toast", id: last, text: t.text, label: t.action?.label, ms });
      hideIn(ms);
    },
    hide() {
      stop();
      if (get().toast) host?.emit({ t: "toasthide", id: get().toast!.id });
      set({ toast: null });
    },
    hold(on) {
      if (on) stop();
      else hideIn(Math.max(AFTER_HOVER_MS, ends - Date.now()));
    },
  };
});

// the queue in Core speaks through the window: its button comes back here. The note may be gone here a moment before it is there
host?.fn("toast.run", ((id: number) => {
  const run = runs.get(id);
  runs.clear();
  run?.();
}) as never);
