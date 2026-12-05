// 30 s Deezer previews of tracks that are not downloaded (album pages): one global <audio>, so the player bar
// can show what sounds and the preview keeps playing when the page is left. The main player and a preview
// never sound together.
import { create } from "zustand";

import { usePlayer } from "../player/store";

export interface PreviewItem {
  key: number; // deezer track id
  url: string;
  title: string;
  artists: string[];
  cover: string | null;
}

interface Preview {
  item: PreviewItem | null;
  playing: boolean;
  posMs: number;
  volume: number;
  toggle(it: PreviewItem): void;
  stop(): void;
  setVolume(v: number): void;
}

const KEY = "hearth.previewVolume";
const audio = typeof Audio !== "undefined" ? new Audio() : null;
const savedVol = (() => {
  try {
    const v = localStorage.getItem(KEY);
    const n = Number(v);
    return v !== null && n >= 0 && n <= 1 ? n : 0.7;
  } catch {
    return 0.7;
  }
})();

export const usePreview = create<Preview>((set, get) => ({
  item: null,
  playing: false,
  posMs: 0,
  volume: savedVol,
  toggle(it) {
    if (!audio) return;
    const cur = get().item;
    if (cur?.key === it.key) {
      if (get().playing) audio.pause();
      else audio.play().catch(() => {});
      return;
    }
    const p = usePlayer.getState();
    if (p.playing) p.pause();
    audio.src = it.url;
    audio.volume = get().volume;
    set({ item: it, posMs: 0 });
    audio.play().catch(() => {}); // a failed load ends in the «error» listener
  },
  stop() {
    audio?.pause();
    set({ item: null, playing: false, posMs: 0 });
  },
  setVolume(v) {
    if (audio) audio.volume = v;
    set({ volume: v });
    try {
      localStorage.setItem(KEY, String(v));
    } catch {
      /* ignore */
    }
  },
}));

if (audio) {
  audio.addEventListener("play", () => usePreview.setState({ playing: true }));
  audio.addEventListener("pause", () => usePreview.setState({ playing: false }));
  audio.addEventListener("ended", () => usePreview.setState({ item: null, playing: false, posMs: 0 }));
  // an expired / missing preview link: close it instead of hanging at 0:00
  audio.addEventListener("error", () => usePreview.setState({ item: null, playing: false, posMs: 0 }));
  let last = 0;
  audio.addEventListener("timeupdate", () => {
    const ms = Math.round(audio.currentTime * 1000);
    if (Math.abs(ms - last) >= 500) usePreview.setState({ posMs: (last = ms) });
  });
  // the main player started: the preview gives way
  usePlayer.subscribe((s, prev) => {
    if (s.playing && !prev.playing && usePreview.getState().item) usePreview.getState().stop();
  });
}
