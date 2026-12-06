// A short note at the bottom with one action («Альбом скрыт · Вернуть», owner 2026-12-06). One at a time.
import { create } from "zustand";

interface Toast {
  id: number;
  text: string;
  action?: { label: string; run: () => void };
}

let timer: ReturnType<typeof setTimeout> | null = null;

export const useToast = create<{ toast: Toast | null; show(t: Omit<Toast, "id">, ms?: number): void; hide(): void }>((set) => ({
  toast: null,
  show(t, ms = 7000) {
    if (timer) clearTimeout(timer);
    set({ toast: { ...t, id: Date.now() } });
    timer = setTimeout(() => set({ toast: null }), ms);
  },
  hide() {
    if (timer) clearTimeout(timer);
    set({ toast: null });
  },
}));
