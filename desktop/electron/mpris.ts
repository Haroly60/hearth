// MPRIS (Linux): exposes the player on D-Bus so playerctl, waybar and niri media keys work.
// Web Audio playback has no HTMLMediaElement, so Chromium's own MediaSession->MPRIS bridge never kicks in.
import type { BrowserWindow } from "electron";

export interface NowPlaying {
  trackId: string | null;
  title: string;
  artists: string[];
  album: string;
  artUrl: string | null;
  durationMs: number;
  positionMs: number;
  playing: boolean;
  volume: number;
  shuffle: boolean;
  repeat: "off" | "all" | "one";
}

type Cmd = { type: string; value?: unknown };

export function setupMpris(getWin: () => BrowserWindow | null, onQuit: () => void) {
  if (process.platform !== "linux") return { update(_: NowPlaying) {} };
  let Player: any;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    Player = require("mpris-service");
  } catch (e) {
    console.warn("[mpris] unavailable:", e);
    return { update(_: NowPlaying) {} };
  }
  let player: any;
  try {
    // no session bus (a bare window manager, a container): it throws, and the whole app did not start (2026-12-24)
    player = Player({
      name: "hearth",
      identity: "Hearth",
      supportedUriSchemes: [],
      supportedMimeTypes: [],
      supportedInterfaces: ["player"],
      desktopEntry: "hearth",
    });
  } catch (e) {
    console.warn("[mpris] no session bus:", e);
    return { update(_: NowPlaying) {} };
  }
  player.on("error", (e: unknown) => console.warn("[mpris]", e));
  player.canRaise = true;
  player.canQuit = true;
  player.canSeek = true;
  player.canControl = true;
  let state: NowPlaying | null = null;
  let stateAt = Date.now();

  const send = (cmd: Cmd) => getWin()?.webContents.send("player:cmd", cmd);
  player.on("play", () => send({ type: "play" }));
  player.on("pause", () => send({ type: "pause" }));
  player.on("playpause", () => send({ type: "toggle" }));
  player.on("stop", () => send({ type: "pause" }));
  player.on("next", () => send({ type: "next" }));
  player.on("previous", () => send({ type: "prev" }));
  player.on("seek", (offsetUs: number) => send({ type: "seekBy", value: offsetUs / 1000 }));
  player.on("position", (e: { position: number }) => send({ type: "seekTo", value: e.position / 1000 }));
  player.on("volume", (v: number) => send({ type: "volume", value: v }));
  player.on("shuffle", (v: boolean) => send({ type: "shuffle", value: v }));
  player.on("loopStatus", (v: string) =>
    send({ type: "repeat", value: v === "Track" ? "one" : v === "Playlist" ? "all" : "off" }),
  );
  player.on("raise", () => {
    const w = getWin();
    w?.show();
    w?.focus();
  });
  player.on("quit", onQuit);
  player.getPosition = () => {
    if (!state) return 0;
    const extra = state.playing ? Date.now() - stateAt : 0;
    return Math.round((state.positionMs + extra) * 1000);
  };

  let lastTrack: string | null = null;
  let lastPos = 0;
  return {
    update(np: NowPlaying) {
      const expected = state ? state.positionMs + (state.playing ? Date.now() - stateAt : 0) : 0;
      state = np;
      stateAt = Date.now();
      if (np.trackId !== lastTrack) {
        lastTrack = np.trackId;
        player.metadata = np.trackId
          ? {
              "mpris:trackid": player.objectPath(`track/${np.trackId.replace(/-/g, "_")}`),
              "mpris:length": Math.round(np.durationMs * 1000),
              ...(np.artUrl ? { "mpris:artUrl": np.artUrl } : {}),
              "xesam:title": np.title,
              "xesam:album": np.album,
              "xesam:artist": np.artists,
            }
          : {};
      } else if (Math.abs(np.positionMs - expected) > 1500 && Math.abs(np.positionMs - lastPos) > 1500) {
        player.seeked(Math.round(np.positionMs * 1000));
      }
      lastPos = np.positionMs;
      const status = np.trackId ? (np.playing ? "Playing" : "Paused") : "Stopped";
      if (player.playbackStatus !== status) player.playbackStatus = status;
      if (Math.abs((player.volume ?? 1) - np.volume) > 0.001) player.volume = np.volume;
      if (player.shuffle !== np.shuffle) player.shuffle = np.shuffle;
      const loop = np.repeat === "one" ? "Track" : np.repeat === "all" ? "Playlist" : "None";
      if (player.loopStatus !== loop) player.loopStatus = loop;
    },
  };
}
