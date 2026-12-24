// What the code of the window expects around it and QuickJS does not have. Python gives four functions (core/hearth/player/host.py):
// __py_send, __py_fetch, __py_store, __py_log; it calls __hearth.tick() and .fetched() from its loop.
interface Py {
  __py_send(m: string): void;
  __py_fetch(id: number, method: string, url: string, body: string | null, limitMs: number): void;
  __py_store(k: string, v: string): void;
  __py_log(level: string, text: string): void;
  __py_boot: string;
}
const g = globalThis as unknown as Py & Record<string, unknown>;
const boot = JSON.parse(g.__py_boot) as { core: string; storage: Record<string, string>; sound?: boolean };
/** the sound is made by a program of Core's, not by the window: it goes on without one */
export const SOUND = !!boot.sound;

const text = (a: unknown[]) => a.map((x) => (x instanceof Error ? `${x.message}\n${x.stack ?? ""}` : typeof x === "string" ? x : JSON.stringify(x))).join(" ");
g.console = Object.fromEntries(["log", "info", "warn", "error", "debug"].map((k) => [k, (...a: unknown[]) => g.__py_log(k, text(a))]));

// ---- timers: a heap would be faster, there are a dozen of them
let n = 0;
const timers = new Map<number, { at: number; f: () => void; every?: number }>();
const add = (f: () => void, ms = 0, every?: number) => {
  timers.set(++n, { at: Date.now() + Math.max(0, ms), f, every });
  return n;
};
g.setTimeout = (f: () => void, ms?: number) => add(f, ms);
g.setInterval = (f: () => void, ms: number) => add(f, ms, Math.max(1, ms));
g.clearTimeout = g.clearInterval = (id?: number) => void timers.delete(id as number);
/** runs what is due; ms until the next one, −1: none */
export function tick(): number {
  const now = Date.now();
  for (const [id, t] of [...timers].filter(([, t]) => t.at <= now).sort((a, b) => a[1].at - b[1].at)) {
    if (!timers.has(id)) continue; // cleared by the one before
    if (t.every) t.at = now + t.every;
    else timers.delete(id);
    try {
      t.f();
    } catch (e) {
      console.error("timer", e);
    }
  }
  let next = -1;
  for (const t of timers.values()) if (next < 0 || t.at - Date.now() < next) next = Math.max(0, t.at - Date.now());
  return next;
}

// ---- fetch: to Core only, answered inside the same process
let asked = 0;
const answers = new Map<number, { ok: (r: unknown) => void; no: (e: Error) => void }>();
g.fetch = (url: string, o: { method?: string; body?: string; signal?: { ms?: number } } = {}) =>
  new Promise((ok, no) => {
    answers.set(++asked, { ok, no });
    g.__py_fetch(asked, o.method ?? "GET", url.startsWith(boot.core) ? url.slice(boot.core.length) : url, o.body ?? null, o.signal?.ms ?? 0);
  });
export function fetched(id: number, status: number, body: string) {
  const a = answers.get(id);
  answers.delete(id);
  if (status > 0) return a?.ok({ ok: status < 400, status, text: async () => body, json: async () => JSON.parse(body) });
  a?.no(status === -1 ? Object.assign(new Error("timeout"), { name: "TimeoutError" }) : new TypeError(body));
}
g.AbortSignal = { timeout: (ms: number) => ({ ms }) };

// ---- storage: the window keeps a copy (brain/link.ts), Core a file
const kept = new Map(Object.entries(boot.storage));
g.localStorage = {
  getItem: (k: string) => kept.get(k) ?? null,
  setItem: (k: string, v: string) => {
    kept.set(k, v);
    g.__py_store(k, v);
  },
  removeItem: (k: string) => void kept.delete(k),
};
g.crypto = {
  randomUUID: () =>
    "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
      const r = Math.floor(Math.random() * 16);
      return (c === "x" ? r : (r & 3) | 8).toString(16);
    }),
};

const closing: (() => void)[] = [];
g.window = globalThis;
g.addEventListener = (type: string, f: () => void) => void (type === "beforeunload" && closing.push(f));
g.removeEventListener = () => {};
let press: ((c: { type: string; value?: unknown }) => void) | null = null;
g.hearth = { coreUrl: boot.core, nowPlaying: (np: object) => send({ t: "np", np }), onPlayerCmd: (f: typeof press) => void (press = f) };
g.__hearthSound = SOUND;
/** a media key, the menu of the tray */
export const pressed = (c: { type: string; value?: unknown }) => press?.(c);
/** as when the window is closed: what was heard is written down, the queue is saved */
export const closed = () => closing.forEach((f) => f());
export const send = (m: object) => g.__py_send(JSON.stringify(m));
