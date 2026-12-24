// Where the queue lives (round 140). As always: in the window, together with everything else. Or in Core (HOST, core/hearth/player/): the same
// code runs there, and the window is a MIRROR of it — it shows the state, passes the presses on and, for now, still makes the sound.
// So the music can one day outlive the window, and another device can hold the same buttons.
import { create, type StateCreator, type StoreApi, type UseBoundStore } from "zustand";

import type { Link } from "./link";

const g = globalThis as { __hearthHost?: HostSide; __hearthMirror?: Link };
export interface HostSide {
  store(name: string, s: StoreApi<object>): void;
  fn(name: string, f: (...a: never[]) => unknown): void;
  emit(m: object): void;
}
export const host = g.__hearthHost ?? null;
export const HOST = !!host;
const link = HOST ? null : (g.__hearthMirror ?? null);
export const MIRROR = !!link;
/** the sound is Core's too: the window only draws it */
export const soundLink = link?.sound ? link : null;

type Hint<T> = (get: () => T, ...a: never[]) => Partial<T>;
interface Ways<T> {
  /** answers that are read at once: computed from the state on either side */
  pure?: (get: () => T) => Partial<T>;
  /** what an action surely does to the state: shown before Core has answered (a slider must not wait for anybody) */
  hints?: Record<string, Hint<T>>;
}

/** A store of the queue's side */
export function shared<T extends object>(name: string, init: StateCreator<T>, { pure, hints }: Ways<T> = {}): UseBoundStore<StoreApi<T>> {
  if (link) return link.mirror(name, pure, hints);
  const s = create<T>((set, get, api) => ({ ...init(set, get, api), ...pure?.(get) }));
  host?.store(name, s as unknown as StoreApi<object>);
  return s;
}

/** A function that does several things to the queue: runs on its side, whole */
export function action<A extends unknown[], R>(name: string, f: (...a: A) => R): (...a: A) => R {
  if (link) return ((...a: A) => link.call(name, a)) as unknown as (...a: A) => R;
  host?.fn(name, f as never);
  return f;
}

/** Listeners and timers of the queue: only where it lives */
export const brain = (f: () => void) => void (MIRROR || f());
/** What belongs to the window (media keys, zoom) */
export const face = (f: () => void) => void (HOST || f());
/** What the system shows of the player: said by the window and, when the sound is Core's, by the queue there */
export const system = (f: () => void) => void ((!HOST || (globalThis as { __hearthSound?: boolean }).__hearthSound) && f());
