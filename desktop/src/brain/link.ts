// The window's end of the line to the queue in Core (core/hearth/api/player.py). One line at a time: a new window takes it over.
import { create, type StoreApi, type UseBoundStore } from "zustand";

import { Codec, type Packed } from "./codec";

type Obj = Record<string, unknown>;
type Hint = (get: () => Obj, ...a: unknown[]) => Obj;
interface Snap {
  stores: Record<string, { state: Packed; fns: string[] }>;
}
export type FromHost =
  | ({ t: "snap" } & Snap)
  | { t: "patch"; s: string; p: Packed }
  | { t: "ack"; id: number; r?: Packed; err?: string }
  | { t: "engine"; id: number; m: string; a: unknown[] }
  | { t: "toast"; id: number; text: string; label?: string; ms?: number }
  | { t: "toasthide"; id: number }
  | { t: "ls"; k: string; v: string }
  /** the sound is Core's: said before the state / its news / a frame of the spectrum (base64, a byte per bin) */
  | { t: "sound"; lat: number; st: Heard }
  | { t: "heard"; lat: number; st: Heard }
  | { t: "viz"; v: string }
  /** «Выйти» in the panel of the system */
  | { t: "quit" };
export interface Heard {
  id: string | null;
  pos: number;
  dur: number;
  playing: boolean;
}

type EngineCall = Extract<FromHost, { t: "engine" }>;

/** kept by the window too, so that the queue is there when it lives in the window again */
export const KEYS = ["hearth.player.v1", "hearth.flow", "hearth.upnext", "hearth.recent.v1", "hearth.pendingEvents", "hearth.queue.at"];

interface Mirrored {
  raw: (p: Obj) => void;
  store: StoreApi<Obj>;
  remote: Obj;
  waiting: Map<string, number>;
}

export class Link {
  private codec = new Codec();
  private ws: WebSocket | null = null;
  private stores = new Map<string, Mirrored>();
  private snap: Snap = { stores: {} };
  private calls = new Map<number, { ok: (v: unknown) => void; no: (e: Error) => void; done?: () => void }>();
  private n = 0;
  /** set by output.ts / the app when they are there */
  private early: EngineCall[] = []; // before the sound of this window is ready
  private play: ((m: EngineCall) => void) | null = null;
  set onEngine(f: (m: EngineCall) => void) {
    this.play = f;
    this.early.splice(0).forEach(f);
  }
  onToast: (m: Extract<FromHost, { t: "toast" | "toasthide" }>) => void = () => {};
  onLine: (up: boolean) => void = () => {};
  /** null: the window makes the sound */
  sound: { st: Heard; at: number; lat: number } | null = null;
  onFrame: (v: string) => void = () => {};

  constructor(private core: string) {}

  /** resolves with the first state */
  open(limitMs = 15_000): Promise<void> {
    return new Promise((ok, no) => {
      const late = setTimeout(() => no(new Error("the queue in Core did not answer")), limitMs);
      const connect = () => {
        const ws = new WebSocket(this.core.replace(/^http/, "ws") + "/player/ws");
        this.ws = ws;
        ws.onopen = () => {
          this.codec.reset();
          ws.send(JSON.stringify({ t: "hello", core: this.core, storage: Object.fromEntries(KEYS.map((k) => [k, localStorage.getItem(k)]).filter(([, v]) => v)) }));
        };
        ws.onmessage = (e) => {
          const m = JSON.parse(e.data as string) as FromHost;
          this.take(m);
          if (m.t === "snap") {
            clearTimeout(late);
            this.onLine(true);
            ok();
          }
        };
        ws.onclose = (e) => {
          if (this.ws !== ws) return; // closed by us
          for (const c of this.calls.values()) c.no(new Error("the line to Core is gone"));
          this.calls.clear();
          this.onLine(false);
          if (e.code !== 4001) setTimeout(connect, 1000); // 4001: another window has it now
        };
      };
      connect();
    });
  }

  close() {
    const ws = this.ws;
    this.ws = null;
    ws?.close();
  }

  send(m: Obj) {
    if (this.ws?.readyState === 1) this.ws.send(JSON.stringify(m));
  }

  private take(m: FromHost) {
    if (m.t === "snap") {
      this.snap = m;
      for (const [name, s] of Object.entries(m.stores)) {
        const x = this.stores.get(name);
        if (x) this.patch(x, this.codec.unpack(s.state) as Obj);
      }
    } else if (m.t === "patch") {
      const p = this.codec.unpack(m.p) as Obj; // also for a store nobody shows yet: it may bring tracks
      const x = this.stores.get(m.s);
      if (x) this.patch(x, p);
      else if (this.snap.stores[m.s]) this.late.push([m.s, p]);
    } else if (m.t === "ack") {
      const c = this.calls.get(m.id);
      this.calls.delete(m.id);
      const r = m.r && this.codec.unpack(m.r);
      c?.done?.();
      if (m.err) c?.no(new Error(m.err));
      else c?.ok(r);
    } else if (m.t === "engine") {
      if (this.play) this.play(m);
      else this.early.push(m);
    }
    else if (m.t === "sound" || m.t === "heard") this.sound = { st: m.st, at: performance.now(), lat: m.lat };
    else if (m.t === "viz") this.onFrame(m.v);
    else if (m.t === "quit") window.hearth?.win?.quit?.();
    else if (m.t === "ls") localStorage.setItem(m.k, m.v);
    else this.onToast(m);
  }
  private late: [string, Obj][] = [];

  private patch(x: Mirrored, p: Obj) {
    const show: Obj = {};
    for (const k in p) {
      x.remote[k] = p[k];
      if (!x.waiting.get(k)) show[k] = p[k]; // the finger is on it: what Core says about it comes after its last answer
    }
    if (Object.keys(show).length) x.raw(show);
  }

  call(fn: string, a: unknown[], done?: () => void): Promise<unknown> {
    const id = ++this.n;
    return new Promise((ok, no) => {
      if (this.ws?.readyState !== 1) {
        done?.();
        return no(new Error("the line to Core is gone"));
      }
      this.calls.set(id, { ok, no, done });
      this.send({ t: "call", id, f: fn, a: this.codec.pack(a) });
    });
  }

  mirror<T extends object>(name: string, pure?: (get: () => T) => Partial<T>, hints?: object): UseBoundStore<StoreApi<T>> {
    const from = this.snap.stores[name];
    if (!from) throw new Error(`Core has no «${name}»`);
    const x: Mirrored = { raw: () => {}, store: null as never, remote: this.codec.unpack(from.state) as Obj, waiting: new Map() };
    for (const [n, p] of this.late) if (n === name) Object.assign(x.remote, p);
    this.late = this.late.filter(([n]) => n !== name);
    const act = (k: string) => (...a: unknown[]) => {
      const hint = (hints as Record<string, Hint> | undefined)?.[k];
      if (!hint) return this.quiet(this.call(`${name}.${k}`, a));
      const p = hint(x.store.getState as () => Obj, ...a);
      const keys = Object.keys(p);
      for (const q of keys) x.waiting.set(q, (x.waiting.get(q) ?? 0) + 1);
      x.raw(p);
      return this.quiet(
        this.call(`${name}.${k}`, a, () => {
          const back: Obj = {};
          for (const q of keys) {
            const left = x.waiting.get(q)! - 1;
            x.waiting.set(q, left);
            if (!left && q in x.remote) back[q] = x.remote[q];
          }
          x.raw(back);
        }),
      );
    };
    const s = create<T>((_set, get) => ({ ...x.remote, ...Object.fromEntries(from.fns.map((k) => [k, act(k)])), ...pure?.(get) }) as T);
    x.raw = s.setState as never;
    x.store = s as never;
    s.setState = ((p: Partial<T> | ((s: T) => Partial<T>)) => void this.quiet(this.call(`${name}.$set`, [typeof p === "function" ? p(s.getState()) : p]))) as never;
    this.stores.set(name, x);
    return s;
  }
  /** nobody waits for most of the presses: a lost one is a line in the console */
  private quiet<P>(p: Promise<P>): Promise<P> {
    p.catch((e) => console.warn("queue:", e));
    return p;
  }
}
