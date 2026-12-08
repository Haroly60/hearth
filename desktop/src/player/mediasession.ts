// Windows (and macOS): the media keys of the keyboard and headphones, and the system panel with the cover, the title and
// the buttons. Chromium gives them to a page with a playing media element; Hearth plays through Web Audio, so a silent
// looped element goes along with the player. Linux has MPRIS (electron/mpris.ts): here it would be a second player there.
export interface MediaNow {
  trackId: string | null;
  title: string;
  artists: string[];
  album: string;
  artUrl: string | null;
  durationMs: number;
  positionMs: number;
  playing: boolean;
}
type Cmd = (type: "play" | "pause" | "next" | "prev" | "seekTo", value?: number) => void;

/** 10 s of silence (under 5 s Chromium takes a sound for a short notification and gives it no keys) */
export function silence(seconds = 10, rate = 8000): Uint8Array<ArrayBuffer> {
  const n = seconds * rate;
  const b = new Uint8Array(44 + n).fill(128, 44); // 8 bit: 128 = zero
  const v = new DataView(b.buffer);
  const text = (at: number, s: string) => [...s].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)));
  text(0, "RIFF");
  v.setUint32(4, 36 + n, true);
  text(8, "WAVEfmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate, true);
  v.setUint16(32, 1, true);
  v.setUint16(34, 8, true);
  text(36, "data");
  v.setUint32(40, n, true);
  return b;
}

export function setupMediaSession(cmd: Cmd): (np: MediaNow) => void {
  const ms = navigator.mediaSession;
  const el = new Audio(URL.createObjectURL(new Blob([silence()], { type: "audio/wav" })));
  el.loop = true;
  ms.setActionHandler("play", () => cmd("play"));
  ms.setActionHandler("pause", () => cmd("pause"));
  ms.setActionHandler("stop", () => cmd("pause"));
  ms.setActionHandler("nexttrack", () => cmd("next"));
  ms.setActionHandler("previoustrack", () => cmd("prev"));
  ms.setActionHandler("seekto", (d) => d.seekTime != null && cmd("seekTo", d.seekTime * 1000));
  let shown = "";
  return (np) => {
    const key = JSON.stringify([np.trackId, np.title, np.artists, np.album, np.artUrl]);
    if (key !== shown) {
      shown = key;
      ms.metadata = np.trackId
        ? new MediaMetadata({ title: np.title, artist: np.artists.join(", "), album: np.album, artwork: np.artUrl ? [{ src: np.artUrl, sizes: "512x512" }] : [] })
        : null;
    }
    if (np.playing && el.paused) void el.play().catch(() => {});
    else if (!np.playing && !el.paused) el.pause();
    ms.playbackState = np.trackId ? (np.playing ? "playing" : "paused") : "none";
    if (np.trackId && np.durationMs > 0)
      ms.setPositionState({ duration: np.durationMs / 1000, position: Math.min(Math.max(0, np.positionMs), np.durationMs) / 1000, playbackRate: 1 });
    else ms.setPositionState();
  };
}
