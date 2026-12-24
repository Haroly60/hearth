// The engine as the queue in Core sees it: the sound is elsewhere (the window now, a program of its own later), here is what is known of it.
import type { AudioEngine, EngineTrack } from "../player/engine";
import { host } from "./index";

type Ev = { type: string; trackId?: string | null; error?: string };
interface State {
  id: string | null;
  pos: number;
  dur: number;
  playing: boolean;
}
const SILENT_MS = 12_000;
const NOTHING: State = { id: null, pos: 0, dur: 0, playing: false };

export class RemoteEngine {
  private st = { ...NOTHING, at: 0 };
  private n = 0;
  private waits = new Map<number, () => void>();
  private listeners = new Set<(e: never) => void>();
  private kept = new Map<string, unknown[]>(); // volume, EQ…: told again to a new window
  private values: Record<string, unknown> = {};

  private tell(m: string, a: unknown[] = []): Promise<void> {
    const id = ++this.n;
    host!.emit({ t: "engine", id, m, a });
    return new Promise((ok) => this.waits.set(id, ok));
  }
  /** from the output */
  heard(m: { st: State; ev?: Ev; done?: number }) {
    this.st = { ...m.st, at: Date.now() };
    if (m.ev) for (const l of this.listeners) l((m.ev.error !== undefined ? { ...m.ev, error: new Error(m.ev.error) } : m.ev) as never);
    if (m.done !== undefined) {
      this.waits.get(m.done)?.();
      this.waits.delete(m.done);
    }
  }
  /** the output is gone, another one will come */
  lost() {
    this.st = { ...NOTHING, at: 0 };
    this.waits.clear();
  }
  greet() {
    this.lost();
    void this.tell("set", [this.values]);
    for (const [m, a] of this.kept) void this.tell(m, a);
  }

  on(fn: (e: never) => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  play(t: EngineTrack, offsetSec = 0, autoplay = true) {
    if (this.st.id !== t.id) this.st = { ...NOTHING, at: 0 }; // as in the engine: another one that is not decoded silences the old one
    const r = this.tell("play", [t, offsetSec, autoplay]);
    for (const l of this.listeners) l({ type: "loading", trackId: t.id } as never); // at once, as the engine does: until the window answers nothing sounds, and that is no «stopped»
    return r;
  }
  setNext(t: EngineTrack | null, gapless: boolean) {
    return this.tell("setNext", [t, gapless]);
  }
  resume() {
    return this.tell("resume");
  }
  pause() {
    this.st = { ...this.st, pos: this.position(), playing: false };
    return this.tell("pause");
  }
  stop() {
    this.st = { ...NOTHING, at: 0 };
    void this.tell("stop");
  }
  seek(sec: number) {
    this.st = { ...this.st, pos: sec, at: Date.now() };
    void this.tell("seek", [sec]);
  }
  setVolume(v: number) {
    this.kept.set("setVolume", [v]);
    void this.tell("setVolume", [v]);
  }
  setEq(gains: number[], on: boolean) {
    this.kept.set("setEq", [gains, on]);
    void this.tell("setEq", [gains, on]);
  }
  private value(k: string, v: unknown) {
    this.values[k] = v;
    void this.tell("set", [{ [k]: v }]);
  }
  set crossfadeSec(v: number) {
    this.value("crossfadeSec", v);
  }
  set normalize(v: boolean) {
    this.value("normalize", v);
  }
  position() {
    const { pos, at, playing, dur } = this.st;
    // counted on only as long as there is news (every 5 s): a sound that has died must not «play» to the end of the song by the clock
    return playing ? Math.min(pos + Math.min(Date.now() - at, SILENT_MS) / 1000, dur) : pos;
  }
  duration() {
    return this.st.dur;
  }
  currentId() {
    return this.st.id;
  }
  get playing() {
    return this.st.playing;
  }
}
export const remoteEngine = () => new RemoteEngine() as unknown as AudioEngine;
