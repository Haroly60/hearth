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
  toggle(it: PreviewItem): void;
  stop(): void;
}

/** One volume for everything (owner 2026-12-05): snippets follow the main slider and mute, with the same
 * perceptual curve. Deezer snippets are mastered loud (≈ −9 LUFS) while normalized tracks play at −18 LUFS:
 * with normalization on they are pulled down ≈ 7 dB so a snippet is not louder than the album around it. */
export function previewGain(): number {
  const p = usePlayer.getState();
  if (p.muted) return 0;
  return Math.max(0, Math.min(1, p.volume)) ** 2 * (p.settings.normalize ? 0.45 : 1);
}

/** The same, live, for components with their own <audio>. */
export const usePreviewGain = () => usePlayer((s) => (s.muted ? 0 : Math.max(0, Math.min(1, s.volume)) ** 2 * (s.settings.normalize ? 0.45 : 1)));

const audio = typeof Audio !== "undefined" ? new Audio() : null;

export const usePreview = create<Preview>((set, get) => ({
  item: null,
  playing: false,
  posMs: 0,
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
    audio.volume = previewGain();
    set({ item: it, posMs: 0 });
    audio.play().catch(() => {}); // a failed load ends in the «error» listener
  },
  stop() {
    audio?.pause();
    set({ item: null, playing: false, posMs: 0 });
  },
}));

if (audio) {
  usePlayer.subscribe(() => {
    audio.volume = previewGain();
  });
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
