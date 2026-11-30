// Global hotkeys (SPEC §7.6). Ignored while typing in inputs.
import { useEffect } from "react";

import { usePlayer } from "../player/store";
import { useNav, useUI } from "./nav";
import { api } from "./api";

export function useHotkeys(onLiked: () => void) {
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      const typing = el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable;
      const p = usePlayer.getState();
      const ui = useUI.getState();
      if ((e.ctrlKey && e.key.toLowerCase() === "k") || (!typing && e.key === "/")) {
        e.preventDefault();
        useNav.getState().go({ page: "search" });
        setTimeout(() => document.querySelector<HTMLInputElement>("#search-input")?.focus(), 30);
        return;
      }
      if (e.key === "Escape" && ui.nowPlaying) return ui.setNowPlaying(false);
      if (typing || e.altKey || e.metaKey) return;
      const range = el.tagName === "INPUT" && (el as HTMLInputElement).type === "range";
      switch (e.key) {
        case " ":
          e.preventDefault();
          return p.toggle();
        case "ArrowLeft":
          if (range) return;
          e.preventDefault();
          return e.ctrlKey ? p.prev() : p.seekBy(-5000);
        case "ArrowRight":
          if (range) return;
          e.preventDefault();
          return e.ctrlKey ? p.next() : p.seekBy(5000);
      }
      if (e.ctrlKey) return;
      switch (e.key.toLowerCase()) {
        case "q":
        case "й":
          return ui.setQueueOpen(!ui.queueOpen);
        case "v":
        case "м":
          return ui.setNowPlaying(!ui.nowPlaying);
        case "s":
        case "ы":
          return p.setShuffle(!p.shuffle);
        case "l":
        case "д": {
          const t = p.current();
          if (!t) return;
          const v = t.liked > 0 ? 0 : 1;
          p.patchTrack(t.id, { liked: v });
          api.like(t.id, v).then(onLiked);
          return;
        }
      }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [onLiked]);
}
