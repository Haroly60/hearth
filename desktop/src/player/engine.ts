// Web Audio playback engine (SPEC §7.3).
// - Tracks are fully decoded to AudioBuffers and scheduled on the AudioContext clock, which gives
//   sample-accurate gapless joins and precise equal-power crossfades.
// - Memory: a decoded track is ~10 MB/min (float32 stereo), so at most two buffers live at once — current and
//   next. The next one is decoded only ~25 s before the current ends (right away for short tracks), and a buffer
//   is dropped as soon as its track has finished sounding.
// - Pause = AudioContext.suspend(): the whole timeline (including a scheduled next track) freezes.
// - Graph: [track sources -> per-track gain (ReplayGain × fade)] -> mix -> (EQ | bypass) -> volume -> analyser -> out

import { HOST, soundLink } from "../brain";
import { coreEngine } from "../brain/coreengine";
import { remoteEngine } from "../brain/remoteengine";

export interface EngineTrack {
  id: string;
  url: string;
  replaygain: number | null;
  /** playback speed that undoes a sped-up upload (Core: ingest/speedcheck.py, files.play_rate); pitch goes with it */
  rate?: number | null;
}

export const EQ_FREQS = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
export const EQ_LIMIT_DB = 6;

interface Slot {
  track: EngineTrack;
  buffer: AudioBuffer;
  source: AudioBufferSourceNode;
  gain: GainNode;
  t0: number; // ctx time that corresponds to track position 0
  startAt: number; // ctx time the source starts sounding
  level: number; // steady-state gain (ReplayGain)
  rate: number; // playbackRate; every time here is heard time: buffer seconds = heard seconds × rate
}

const rateOf = (t: EngineTrack) => (t.rate && t.rate > 0.5 && t.rate < 2 ? t.rate : 1);
/** how long the track sounds */
const len = (s: { buffer: AudioBuffer; rate: number }) => s.buffer.duration / s.rate;

type EngineEvent =
  | { type: "advance"; trackId: string } // scheduled next track became current (auto transition)
  | { type: "ended" } // current track finished and nothing was scheduled
  | { type: "error"; trackId: string; error: Error }
  | { type: "nextError"; trackId: string; error: Error } // the preloaded next track can't be played: pick another
  | { type: "loading"; trackId: string | null };

const CURVE_N = 128;
const fadeOut = new Float32Array(CURVE_N);
const fadeIn = new Float32Array(CURVE_N);
for (let i = 0; i < CURVE_N; i++) {
  const x = i / (CURVE_N - 1);
  fadeOut[i] = Math.cos((x * Math.PI) / 2); // equal power: cos² + sin² = 1
  fadeIn[i] = Math.sin((x * Math.PI) / 2);
}
const scaled = (c: Float32Array, k: number) => c.map((v) => v * k);

/** The same audio: a track whose file was swapped («Не та версия») keeps its id, the URL is new. */
const ready = (slot: { track: EngineTrack; buffer: AudioBuffer } | null, t: EngineTrack) =>
  slot && slot.track.id === t.id && slot.track.url === t.url ? slot.buffer : null;

export class AudioEngine {
  readonly ctx: AudioContext;
  readonly analyser: AnalyserNode;
  /** Pre-EQ, pre-volume tap for the visualizer: the picture doesn't shrink when you turn it down. */
  readonly viz: AnalyserNode;
  private mix: GainNode;
  private preamp: GainNode;
  private filters: BiquadFilterNode[];
  private volumeNode: GainNode;
  private eqActive = false;

  private cur: Slot | null = null;
  private next: Slot | null = null;
  private fading: Slot[] = [];
  private gen = 0; // invalidates stale async loads
  private starting = 0; // gen of a play() still decoding (0 = none): the old track ending meanwhile is not «ended»
  private nextGen = 0;
  private loads = new Map<string, Promise<AudioBuffer>>(); // in-flight fetch+decode only, never a cache
  private nextLoading = -1; // nextGen whose decode is running
  private pendingNext: { track: EngineTrack; gapless: boolean } | null = null;
  private listeners = new Set<(e: EngineEvent) => void>();

  crossfadeSec = 2;
  normalize = true;

  constructor() {
    // 44.1 kHz = the rate of almost the whole library: no resampling on decode, and 8% less than 48 kHz buffers
    this.ctx = new AudioContext({ latencyHint: "playback", sampleRate: 44100 });
    this.mix = this.ctx.createGain();
    this.preamp = this.ctx.createGain();
    this.filters = EQ_FREQS.map((f) => {
      const b = this.ctx.createBiquadFilter();
      b.type = "peaking";
      b.frequency.value = f;
      b.Q.value = 1.0;
      b.gain.value = 0;
      return b;
    });
    for (let i = 0; i < this.filters.length - 1; i++) this.filters[i].connect(this.filters[i + 1]);
    this.preamp.connect(this.filters[0]);
    this.volumeNode = this.ctx.createGain();
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 4096;
    this.analyser.smoothingTimeConstant = 0.75;
    this.viz = this.ctx.createAnalyser();
    this.viz.fftSize = 4096;
    this.viz.smoothingTimeConstant = 0.55;
    this.viz.minDecibels = -95;
    this.viz.maxDecibels = -20;
    this.mix.connect(this.viz);
    this.mix.connect(this.volumeNode); // EQ bypassed by default
    this.filters[this.filters.length - 1].connect(this.volumeNode);
    this.volumeNode.connect(this.analyser);
    this.analyser.connect(this.ctx.destination);
    // silent until the first play: a running AudioContext keeps the audio service busy (~1.6 % of a core)
    this.want = "stop";
    void this.ctx.suspend();
    // suspended: the clock of the sound stands, there is nothing to watch (it ran 25 times a second in silence too)
    this.ctx.addEventListener?.("statechange", () => this.wake());
  }

  private timer: ReturnType<typeof setTimeout> | null = null;
  /** Looks at the sound now and then exactly when something is due; not at all while it stands. */
  private wake() {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.tick();
      if (this.ctx.state === "running" || this.starting) this.wake();
    }, this.nextLook());
  }
  private nextLook(): number {
    const now = this.ctx.currentTime;
    // the next one takes over / the current one ends; half a second is for the preload and for what was put next meanwhile
    const due = this.next ? this.next.startAt : this.cur ? this.cur.t0 + len(this.cur) : now;
    return Math.max(40, Math.min(500, (due - now) * 1000 + 5));
  }

  on(fn: (e: EngineEvent) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  private emit(e: EngineEvent) {
    this.listeners.forEach((l) => l(e));
  }

  // ---- loading ---------------------------------------------------------------------------
  /** Lead time for decoding the next track: enough for a slow decode plus the longest crossfade (6 s). */
  static readonly PRELOAD_SEC = 25;
  /** Tracks shorter than this get their successor decoded immediately. */
  static readonly SHORT_SEC = 30;

  /** Decoded audio for `t`: reuses the buffer of the current/next slot or a running decode, never a cache. */
  private load(t: EngineTrack): Promise<AudioBuffer> {
    const have = ready(this.cur, t) ?? ready(this.next, t);
    if (have) return Promise.resolve(have);
    let p = this.loads.get(t.url);
    if (!p) {
      p = fetch(t.url)
        .then((r) => {
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          return r.arrayBuffer();
        })
        .then((ab) => this.ctx.decodeAudioData(ab)) // detaches `ab`: the compressed bytes go right away
        .finally(() => this.loads.delete(t.url));
      this.loads.set(t.url, p);
    }
    return p;
  }

  private level(t: EngineTrack): number {
    if (!this.normalize || t.replaygain == null) return 1;
    return Math.min(10 ** (t.replaygain / 20), 1.5); // cap boost at ~+3.5 dB to avoid clipping
  }

  private makeSlot(track: EngineTrack, buffer: AudioBuffer, startAt: number, offset: number): Slot {
    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    const rate = rateOf(track);
    source.playbackRate.value = rate;
    const gain = this.ctx.createGain();
    const level = this.level(track);
    gain.gain.setValueAtTime(level, 0);
    source.connect(gain).connect(this.mix);
    source.start(startAt, offset * rate);
    source.onended = () => source.disconnect(); // lets the node — and with it the buffer — be collected
    return { track, buffer, source, gain, t0: startAt - offset, startAt, level, rate };
  }

  private kill(slot: Slot | null, fadeMs = 30) {
    if (!slot) return;
    const now = this.ctx.currentTime;
    const g = slot.gain.gain;
    g.cancelScheduledValues(now);
    if (this.ctx.state === "running" && now >= slot.startAt) {
      g.setValueAtTime(g.value, now);
      g.linearRampToValueAtTime(0, now + fadeMs / 1000);
      try {
        slot.source.stop(now + fadeMs / 1000 + 0.01);
      } catch {
        /* already stopped */
      }
    } else {
      try {
        slot.source.stop();
      } catch {
        /* never started */
      }
    }
    setTimeout(() => {
      slot.gain.disconnect();
      slot.source.disconnect();
    }, fadeMs + 100);
  }

  // ---- transport ---------------------------------------------------------------------------
  /** Start `track` at `offsetSec`. Resolves once audio is scheduled. */
  async play(track: EngineTrack, offsetSec = 0, autoplay = true): Promise<void> {
    const gen = ++this.gen;
    this.starting = gen;
    if (autoplay) this.want = "run"; // the intent now; a pause() while it decodes overrides it
    this.nextGen++;
    this.pendingNext = null; // the store schedules a new next once this one is playing
    // «next» pressed with the next track already decoded: take its buffer instead of decoding again
    const have = ready(this.next, track) ?? ready(this.cur, track);
    this.kill(this.next, 0);
    this.next = null;
    this.emit({ type: "loading", trackId: track.id });
    // the chosen track still has to be fetched (owner 2026-12-13, Windows: a clicked track was downloading and the
    // old one played on all that time): the old one fades out now, silence while it loads
    if (!have && this.cur && this.cur.track.id !== track.id) {
      this.kill(this.cur, 120);
      this.cur = null;
      this.fading.forEach((s) => this.kill(s, 0));
      this.fading = [];
    }
    let buffer: AudioBuffer;
    try {
      buffer = have ?? (await this.load(track));
    } catch (e) {
      if (gen === this.gen) {
        this.starting = 0;
        this.emit({ type: "error", trackId: track.id, error: e as Error });
      }
      return;
    }
    if (gen !== this.gen) return;
    this.starting = 0;
    this.kill(this.cur);
    this.fading.forEach((s) => this.kill(s));
    this.fading = [];
    const offset = Math.max(0, Math.min(offsetSec, buffer.duration / rateOf(track) - 0.05));
    this.cur = this.makeSlot(track, buffer, this.ctx.currentTime + 0.03, offset);
    this.wake();
    this.emit({ type: "loading", trackId: null });
    // paused while it was decoding (owner 2026-12-05, Windows «Поток»: the sound came on under «paused»)
    if (autoplay && this.wanted() === "run") await this.resume();
  }

  // The last call wins: a pause that comes while resume() is still waiting for the AudioContext (or the
  // other way round) used to be dropped — the state said «paused» while the sound played on.
  private want: "run" | "stop" = "run";
  /** read after an await: another call may have changed it meanwhile */
  private wanted() {
    return this.want;
  }
  async resume() {
    this.want = "run";
    if (this.ctx.state !== "running") await this.ctx.resume();
    if (this.wanted() === "stop" && this.ctx.state === "running") await this.ctx.suspend();
  }
  async pause() {
    this.want = "stop";
    if (this.ctx.state !== "suspended") await this.ctx.suspend();
    if (this.wanted() === "run" && this.ctx.state !== "running") await this.ctx.resume();
  }
  get playing() {
    return this.ctx.state === "running" && this.cur !== null;
  }

  stop() {
    this.gen++;
    this.wake();
    this.starting = 0;
    this.nextGen++;
    this.kill(this.cur);
    this.kill(this.next, 0);
    this.fading.forEach((s) => this.kill(s, 0));
    this.cur = this.next = null;
    this.fading = [];
    this.pendingNext = null;
  }

  seek(sec: number) {
    const c = this.cur;
    if (!c) return;
    const nx = this.next; // keep an already decoded next: it is rescheduled against the new end time
    if (nx) this.kill(nx, 0);
    this.next = null;
    this.kill(c, 15);
    const offset = Math.max(0, Math.min(sec, len(c) - 0.05));
    this.cur = this.makeSlot(c.track, c.buffer, this.ctx.currentTime + 0.02, offset);
    this.wake();
    const pn = this.pendingNext;
    if (!pn) return;
    this.nextGen++;
    if (nx && ready(nx, pn.track)) this.scheduleNext(pn.track, nx.buffer, pn.gapless);
    else this.maybeLoadNext();
  }

  position(): number {
    const c = this.cur;
    if (!c) return 0;
    return Math.max(0, Math.min(this.ctx.currentTime - c.t0, len(c)));
  }
  /** Position the listener hears right now: scheduled position minus output latency (for lyrics sync). */
  audiblePosition(): number {
    const lat = (this.ctx.outputLatency || 0) + (this.ctx.baseLatency || 0);
    return Math.max(0, this.position() - (this.ctx.state === "running" ? lat : 0));
  }

  duration(): number {
    return this.cur ? len(this.cur) : 0;
  }
  currentId(): string | null {
    return this.cur?.track.id ?? null;
  }

  /** Set the track that follows the current one. gapless=true -> exact join, no crossfade.
   *  Decoding is deferred until PRELOAD_SEC before the end (see maybeLoadNext). */
  async setNext(track: EngineTrack | null, gapless: boolean): Promise<void> {
    this.nextGen++;
    const old = this.next;
    if (old) {
      this.kill(old, 0);
      this.next = null;
      if (this.cur) {
        const g = this.cur.gain.gain;
        g.cancelScheduledValues(0);
        g.setValueAtTime(this.cur.level, this.ctx.currentTime);
      }
    }
    this.wake();
    this.pendingNext = track ? { track, gapless } : null;
    if (!track || !this.cur) return;
    if (old && ready(old, track)) this.scheduleNext(track, old.buffer, gapless);
    else this.maybeLoadNext();
  }

  /** Start decoding the pending next track once the current one is close to its end (or short). */
  private maybeLoadNext() {
    const pn = this.pendingNext;
    const cur = this.cur;
    if (!pn || !cur || this.next || this.nextLoading === this.nextGen) return;
    const left = cur.t0 + len(cur) - this.ctx.currentTime;
    const lead = Math.max(AudioEngine.PRELOAD_SEC, this.crossfadeSec + 15);
    if (len(cur) >= AudioEngine.SHORT_SEC && left > lead) return;
    const gen = (this.nextLoading = this.nextGen);
    this.load(pn.track).then(
      (buffer) => {
        if (this.nextLoading === gen) this.nextLoading = -1;
        if (gen === this.nextGen && this.cur === cur) this.scheduleNext(pn.track, buffer, pn.gapless);
      },
      (e) => {
        if (this.nextLoading === gen) this.nextLoading = -1;
        if (gen !== this.nextGen) return;
        // Used to just drop the next track: "ended" then fired at the end of the current one and the store took it
        // for the end of the queue (paused, slider at 0). Now the store schedules the following playable track.
        this.pendingNext = null;
        this.emit({ type: "nextError", trackId: pn.track.id, error: e as Error });
      },
    );
  }

  private scheduleNext(track: EngineTrack, buffer: AudioBuffer, gapless: boolean) {
    const cur = this.cur;
    if (!cur) return;
    const curEnd = cur.t0 + len(cur);
    const now = this.ctx.currentTime;
    let xf = gapless ? 0 : Math.min(this.crossfadeSec, len(cur) / 3, buffer.duration / rateOf(track) / 3);
    let startAt = curEnd - xf;
    if (startAt < now + 0.05) {
      // too late for a full fade: shorten it, or start right away
      xf = Math.max(0, curEnd - (now + 0.05));
      startAt = now + 0.05;
      if (gapless) xf = 0;
    }
    const slot = this.makeSlot(track, buffer, startAt, 0);
    if (xf > 0.01) {
      slot.gain.gain.cancelScheduledValues(0);
      slot.gain.gain.setValueAtTime(0, 0);
      slot.gain.gain.setValueCurveAtTime(scaled(fadeIn, slot.level), startAt, xf);
      const g = cur.gain.gain;
      g.cancelScheduledValues(0);
      g.setValueAtTime(cur.level, 0);
      g.setValueCurveAtTime(scaled(fadeOut, cur.level), startAt, xf);
    }
    this.next = slot;
    this.wake();
  }

  private tick() {
    const now = this.ctx.currentTime;
    if (this.next && now >= this.next.startAt) {
      if (this.cur) this.fading.push(this.cur);
      this.cur = this.next;
      this.next = null;
      this.pendingNext = null;
      this.emit({ type: "advance", trackId: this.cur.track.id });
    } else if (this.cur && !this.next && !this.pendingNext && now >= this.cur.t0 + len(this.cur)) {
      const ended = this.cur;
      this.cur = null;
      this.kill(ended, 0);
      // skipped near its end and the chosen track is still decoding (Windows, «Поток»): not the end of the queue.
      // «ended» here made the store pause, then the new track started anyway — sound with «paused» shown
      if (!this.starting) this.emit({ type: "ended" });
    }
    this.fading = this.fading.filter((s) => {
      if (now > s.t0 + len(s) + 0.1) {
        s.gain.disconnect();
        s.source.disconnect();
        return false;
      }
      return true;
    });
    // nothing left to sound (queue ended, a load failed, stop()): let the audio device rest — not while a play()
    // is decoding: it resumes right after, and a suspend racing that resume could win
    if (!this.cur && !this.next && !this.fading.length && !this.starting && this.ctx.state === "running") void this.ctx.suspend();
    this.maybeLoadNext();
  }

  // ---- output chain ----------------------------------------------------------------------
  setVolume(v: number) {
    // perceptual curve
    this.volumeNode.gain.setTargetAtTime(Math.max(0, Math.min(1, v)) ** 2, this.ctx.currentTime, 0.015);
  }

  /** gains in dB per EQ_FREQS band, clamped to ±6 dB. All-zero (or disabled) = true bypass. */
  setEq(gains: number[], enabled: boolean) {
    const g = gains.map((x) => Math.max(-EQ_LIMIT_DB, Math.min(EQ_LIMIT_DB, x)));
    const active = enabled && g.some((x) => Math.abs(x) > 0.05);
    this.filters.forEach((f, i) => f.gain.setTargetAtTime(g[i] ?? 0, this.ctx.currentTime, 0.02));
    // automatic preamp against clipping: pull down by the largest boost
    const boost = Math.max(0, ...g);
    this.preamp.gain.setTargetAtTime(10 ** (-boost / 20), this.ctx.currentTime, 0.02);
    if (active === this.eqActive) return;
    this.eqActive = active;
    this.mix.disconnect();
    this.mix.connect(this.viz);
    this.mix.connect(active ? this.preamp : this.volumeNode);
  }
}

/** in Core there is no sound: it tells the window what to play */
export const engine: AudioEngine = HOST ? remoteEngine() : soundLink ? coreEngine(soundLink) : new AudioEngine();
// for scripts/memprobe.mjs (decoded buffer accounting)
(globalThis as { __hearthEngine?: AudioEngine }).__hearthEngine = engine;
