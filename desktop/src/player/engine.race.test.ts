// Windows report (2026-12-05): after many skips in «Поток» the button showed «paused» while a track played.
// Two races: the old track reached its end while the chosen one was still decoding («ended» → the store paused,
// then the new track started anyway), and a pause pressed while a track decodes was undone when it finished.
import { beforeEach, describe, expect, it, vi } from "vitest";

class Param {
  value = 1;
  setValueAtTime() {}
  cancelScheduledValues() {}
  linearRampToValueAtTime() {}
  setTargetAtTime() {}
  setValueCurveAtTime() {}
}
class Node {
  gain = new Param();
  frequency = new Param();
  Q = new Param();
  type = "";
  fftSize = 0;
  smoothingTimeConstant = 0;
  minDecibels = 0;
  maxDecibels = 0;
  buffer: unknown = null;
  onended: (() => void) | null = null;
  connect(n: Node) {
    return n;
  }
  disconnect() {}
  start() {}
  stop() {}
}
class FakeCtx {
  static last: FakeCtx;
  currentTime = 0;
  state: "running" | "suspended" = "running";
  baseLatency = 0;
  outputLatency = 0;
  destination = new Node();
  decodes: { resolve: (b: unknown) => void }[] = [];
  constructor() {
    FakeCtx.last = this;
  }
  createGain = () => new Node();
  createAnalyser = () => new Node();
  createBiquadFilter = () => new Node();
  createBufferSource = () => new Node();
  decodeAudioData() {
    return new Promise((resolve) => this.decodes.push({ resolve }));
  }
  async suspend() {
    this.state = "suspended";
  }
  async resume() {
    this.state = "running";
  }
}
vi.stubGlobal("AudioContext", FakeCtx);
vi.stubGlobal("fetch", async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(8) }));
vi.useFakeTimers();

const { engine } = await import("./engine");
const ctx = () => FakeCtx.last;
const track = (id: string) => ({ id, url: `http://x/${id}`, replaygain: null }) as never;
const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

describe("engine while a chosen track decodes", () => {
  let events: string[];
  beforeEach(async () => {
    engine.stop();
    events = [];
    engine.on((e) => events.push(e.type));
    // a current track of 10 s, playing
    const p = engine.play(track("old"));
    await flush();
    ctx().decodes.shift()!.resolve({ duration: 10 });
    await p;
    events = [];
  });

  it("the old track ending meanwhile is not the end of the queue", async () => {
    const p = engine.play(track("new")); // skip: «new» decodes slowly
    await flush();
    ctx().currentTime = 11; // «old» ran out
    vi.advanceTimersByTime(50);
    expect(events).not.toContain("ended");
    expect(ctx().state).toBe("running");
    ctx().decodes.shift()!.resolve({ duration: 100 });
    await p;
    expect(engine.currentId()).toBe("new");
    expect(engine.playing).toBe(true);
  });

  it("a pause while it decodes stays a pause", async () => {
    const p = engine.play(track("new"));
    await flush();
    await engine.pause();
    ctx().decodes.shift()!.resolve({ duration: 100 });
    await p;
    expect(engine.currentId()).toBe("new");
    expect(ctx().state).toBe("suspended");
    expect(engine.playing).toBe(false);
  });
});
