// The engine as the window sees it when the sound is Core's (core/hearth/player/sound.py): where the song is, for the words, and its
// spectrum, for the pictures. The frames are asked for only while somebody draws them.
import type { AudioEngine } from "../player/engine";
import type { Link } from "./link";

const MIN = -95;
const MAX = -20;
const IDLE_MS = 1000;

export function coreEngine(link: Link): AudioEngine {
  const bins = new Uint8Array(2048);
  let last = 0;
  let on = false;
  link.onFrame = (v) => {
    const s = atob(v);
    for (let i = 0; i < bins.length; i++) bins[i] = s.charCodeAt(i);
  };
  const asked = () => {
    last = performance.now();
    if (on) return;
    on = true;
    link.send({ t: "viz", on: true });
    const look = setInterval(() => {
      if (performance.now() - last < IDLE_MS) return;
      clearInterval(look);
      on = false;
      link.send({ t: "viz", on: false });
    }, IDLE_MS);
  };
  const st = () => link.sound!.st;
  const position = () => {
    const { at } = link.sound!;
    return st().playing ? Math.min(st().pos + Math.min(performance.now() - at, 12_000) / 1000, st().dur || Infinity) : st().pos;
  };
  const viz = {
    fftSize: 4096,
    frequencyBinCount: 2048,
    minDecibels: MIN,
    maxDecibels: MAX,
    getFloatFrequencyData(out: Float32Array) {
      asked();
      const quiet = !st().playing;
      for (let i = 0; i < out.length; i++) out[i] = quiet || !bins[i] ? -Infinity : MIN + (bins[i] / 255) * (MAX - MIN);
    },
  };
  return {
    viz,
    analyser: viz,
    ctx: { sampleRate: 44100, state: "running" },
    position,
    audiblePosition: () => Math.max(0, position() - (st().playing ? link.sound!.lat : 0)),
    duration: () => st().dur,
    currentId: () => st().id,
    get playing() {
      return st().playing;
    },
    on: () => () => {},
  } as unknown as AudioEngine;
}
