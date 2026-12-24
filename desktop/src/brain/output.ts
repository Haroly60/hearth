// The window makes the sound of the queue that lives in Core: does what it is told, says what has happened.
import { type AudioEngine, engine } from "../player/engine";
import { useToast } from "../lib/toast";
import type { Link } from "./link";

export function connectOutput(link: Link) {
  if (!link.sound) sound(link);
  toasts(link);
}

function sound(link: Link) {
  const st = () => ({ id: engine.currentId(), pos: engine.position(), dur: engine.duration(), playing: engine.playing });
  const tell = (more: object = {}) => link.send({ t: "st", st: st(), ...more });
  engine.on((e) => tell({ ev: "error" in e ? { ...e, error: String(e.error.message ?? e.error) } : e }));
  engine.ctx.addEventListener?.("statechange", () => tell());
  link.onEngine = (m) => {
    if (m.m === "set") return void Object.assign(engine, m.a[0]);
    const r = (engine[m.m as keyof AudioEngine] as (...a: unknown[]) => unknown).apply(engine, m.a);
    // play: Core schedules what comes next once this one sounds
    if (r instanceof Promise) void r.finally(() => tell({ done: m.id }));
    else tell({ done: m.id });
  };
  setInterval(() => engine.playing && tell(), 5000); // the clocks of the two agree
  link.onLine = (up) => up || engine.stop();
}

function toasts(link: Link) {
  const ids = new Map<number, number>();
  link.onToast = (m) => {
    if (m.t === "toasthide") {
      if (useToast.getState().toast?.id === ids.get(m.id)) useToast.getState().hide();
      return;
    }
    useToast.getState().show({ text: m.text, action: m.label ? { label: m.label, run: () => void link.call("toast.run", [m.id]).catch(() => {}) } : undefined }, m.ms);
    ids.set(m.id, useToast.getState().toast!.id);
  };
}
