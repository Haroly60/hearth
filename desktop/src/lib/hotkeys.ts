// Global hotkeys (SPEC §7.6). Ignored while typing in inputs.
import { useEffect } from "react";

import { useMenu } from "../components/ContextMenu";
import { usePlayer } from "../player/store";
import { useLayout } from "./layout";
import { useNav, useUI } from "./nav";
import { api } from "./api";
import { togglePlay, usePreview } from "./preview";

const seekBy = (ms: number) => {
  const v = usePreview.getState();
  if (v.item) v.seek(v.posMs + ms);
  else usePlayer.getState().seekBy(ms);
};

const TEXT_INPUTS = new Set(["text", "search", "number", "email", "password", "url", "tel", "date", "time"]);

/** Where keys must type, not control the player. A slider, checkbox or button is not typing. */
export function isTyping(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  if (el.isContentEditable || el.tagName === "TEXTAREA" || el.tagName === "SELECT") return true;
  return el.tagName === "INPUT" && TEXT_INPUTS.has((el as HTMLInputElement).type);
}

export function useHotkeys(onLiked: () => void) {
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      const typing = isTyping(el);
      const p = usePlayer.getState();
      const ui = useUI.getState();
      if (((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") || (!typing && e.key === "/")) {
        e.preventDefault();
        // «Поиск» lives on «Главная» only: hidden in the sidebar, a block there
        const shown = (z: "sidebar" | "home") => useLayout.getState().zones[z].some((i) => i.id === "search" && !i.hidden);
        const nav = useNav.getState();
        const page = shown("home") && (nav.route.page === "home" || !shown("sidebar")) ? "home" : "search";
        if (ui.nowPlaying) ui.setNowPlaying(false);
        if (nav.route.page !== page) nav.go({ page });
        const focus = () => {
          const el = document.querySelector<HTMLInputElement>("#search-input");
          if (!el || document.activeElement === el) return; // the second call must not select what was typed meanwhile
          el.focus();
          el.select(); // the last query is still there: typing starts a new one
        };
        focus(); // already there: the next key must type, not be a hotkey
        setTimeout(focus, 30);
        return;
      }
      if (e.key === "Escape" && useMenu.getState().open) return; // the menu closes by itself, what is under it stays
      if (e.key === "Escape" && ui.nowPlaying) return ui.setNowPlaying(false);
      if (typing || e.altKey || e.metaKey) return;
      const range = el.tagName === "INPUT" && (el as HTMLInputElement).type === "range";
      switch (e.key) {
        case " ":
          e.preventDefault();
          return togglePlay();
        case "ArrowLeft":
          if (range) return;
          e.preventDefault();
          return e.ctrlKey ? p.prev() : seekBy(-5000);
        case "ArrowRight":
          if (range) return;
          e.preventDefault();
          return e.ctrlKey ? p.next() : seekBy(5000);
      }
      if (e.ctrlKey) return;
      switch (e.key.toLowerCase()) {
        case "q":
        case "й":
          return ui.setQueueOpen(!ui.queueOpen);
        case "v":
        case "м":
          return ui.cycleNowPlaying();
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
    // Space = play/pause wherever focus is (after a click on a slider, button, checkbox, card…): caught in
    // the capture phase before the element sees it, so nothing scrolls, no button is «pressed» and no
    // element-level handler toggles a second time. Only text fields keep their space.
    const space = (e: KeyboardEvent) => {
      if (e.key !== " " || isTyping(e.target) || e.altKey || e.metaKey || e.ctrlKey) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.type === "keydown" && !e.repeat) togglePlay();
    };
    window.addEventListener("keydown", space, true);
    window.addEventListener("keyup", space, true); // a focused button would «click» on keyup
    window.addEventListener("keydown", h);
    return () => {
      window.removeEventListener("keydown", space, true);
      window.removeEventListener("keyup", space, true);
      window.removeEventListener("keydown", h);
    };
  }, [onLiked]);
}
