// The queue inside Core: this file and all it imports is one script for QuickJS (scripts/build-main.mjs → dist-electron/player-host.js).
import { closed, fetched, pressed, send, SOUND, tick } from "./env";
import { Codec, type Packed } from "./codec";
import type { HostSide } from "./index";
import type { StoreApi } from "zustand";

const codec = new Codec();
const stores = new Map<string, StoreApi<Record<string, unknown>>>();
const fns = new Map<string, (...a: unknown[]) => unknown>();
let there = false; // a window is on the line

const side: HostSide = {
  store(name, s0) {
    const s = s0 as StoreApi<Record<string, unknown>>;
    stores.set(name, s);
    s.subscribe((now, was) => {
      if (!there) return;
      const p: Record<string, unknown> = {};
      let some = false;
      for (const k in now) if (now[k] !== was[k] && typeof now[k] !== "function") (p[k] = now[k]), (some = true);
      if (some) send({ t: "patch", s: name, p: codec.pack(p) });
    });
  },
  fn: (name, f) => void fns.set(name, f as never),
  emit: (m) => void ((there || (SOUND && (m as { t: string }).t === "engine")) && send(m)),
};
(globalThis as { __hearthHost?: HostSide }).__hearthHost = side;

const ready = (async () => {
  const [{ usePlayer }, { engine }, , { api }] = await Promise.all([import("../player/store"), import("../player/engine"), import("../lib/flow"), import("../lib/api")]);
  // the queue is remembered by the ids
  for (let i = 0; i < 5; i++) {
    try {
      await usePlayer.getState().restore(new Map((await api.tracks()).map((t) => [t.id, t])));
      break;
    } catch (e) {
      console.warn("the library is not there yet", e);
      await new Promise((ok) => setTimeout(ok, 500));
    }
  }
  return engine as unknown as import("./remoteengine").RemoteEngine;
})();
ready.catch((e) => console.error("the queue did not start", e));

const called = async (f: string, a: unknown[]): Promise<unknown> => {
  const own = fns.get(f);
  if (own) return own(...a);
  const [s, m] = f.split(".");
  const st = stores.get(s);
  if (!st) throw new Error(`no ${f}`);
  if (m === "$set") return st.setState(a[0] as object);
  return (st.getState()[m] as (...a: unknown[]) => unknown)(...a);
};

type FromWindow =
  | { t: "hello" }
  | { t: "gone" }
  | { t: "cmd"; cmd: { type: string; value?: unknown } }
  | { t: "call"; id: number; f: string; a: Packed }
  | { t: "st"; st: never; ev?: never; done?: number };

(globalThis as Record<string, unknown>).__hearth = {
  tick,
  fetched,
  closed,
  message(text: string) {
    const m = JSON.parse(text) as FromWindow;
    if (m.t === "hello")
      void ready.then((engine) => {
        codec.reset();
        there = true;
        const snap: Record<string, unknown> = {};
        for (const [name, s] of stores) {
          const st = s.getState();
          snap[name] = { state: codec.pack(st), fns: Object.keys(st).filter((k) => typeof st[k] === "function") };
        }
        send({ t: "snap", stores: snap });
        if (!SOUND) engine.greet(); // a new window knows nothing yet
      });
    else if (m.t === "gone")
      void ready.then((engine) => {
        there = false;
        if (SOUND) return; // it plays on
        closed();
        engine.lost();
        stores.get("player")!.setState({ playing: false, loading: false });
      });
    else if (m.t === "cmd") void ready.then(() => pressed(m.cmd));
    else if (m.t === "call") {
      const a = codec.unpack(m.a) as unknown[];
      called(m.f, a).then(
        // the state it has changed is on its way already, in front of this answer
        (r) => send({ t: "ack", id: m.id, r: r === undefined || typeof r === "function" ? undefined : codec.pack(r) }),
        (e) => {
          console.warn(m.f, e);
          send({ t: "ack", id: m.id, err: String((e as Error)?.message ?? e) });
        },
      );
    } else if (m.t === "st") void ready.then((engine) => engine.heard(m));
  },
};
