// Between the window and the queue in Core: tracks travel once, later by their id. A queue of a thousand tracks is sent on every
// «play next» otherwise (0.7 MB). Each side keeps the object it has last seen of a track; a changed one is a new object and goes again.
type Obj = Record<string, unknown>;
const isTrack = (v: Obj) => typeof v.id === "string" && Array.isArray(v.artists) && typeof v.duration_ms === "number" && "title" in v;

export interface Packed {
  v: unknown;
  /** tracks the other side does not have */
  tracks: Obj[];
}

export class Codec {
  private known = new Map<string, Obj>();
  reset() {
    this.known.clear();
  }
  pack(value: unknown): Packed {
    const tracks: Obj[] = [];
    const go = (v: unknown): unknown => {
      if (typeof v === "function") return undefined;
      if (Array.isArray(v)) return v.map(go);
      if (!v || typeof v !== "object") return v;
      const proto = Object.getPrototypeOf(v);
      if (proto !== Object.prototype && proto !== null) return undefined; // a click that came along with onClick={next}
      const o = v as Obj;
      if (isTrack(o)) {
        const id = o.id as string;
        if (this.known.get(id) !== o) {
          this.known.set(id, o);
          tracks.push(o);
        }
        return { $t: id };
      }
      const out: Obj = {};
      for (const k in o) if (typeof o[k] !== "function") out[k] = go(o[k]);
      return out;
    };
    return { v: go(value), tracks };
  }
  unpack(p: Packed): unknown {
    for (const t of p.tracks) this.known.set(t.id as string, t);
    const go = (v: unknown): unknown => {
      if (Array.isArray(v)) return v.map(go);
      if (!v || typeof v !== "object") return v;
      const o = v as Obj;
      if (typeof o.$t === "string") return this.known.get(o.$t) ?? null;
      const out: Obj = {};
      for (const k in o) out[k] = go(o[k]);
      return out;
    };
    return go(p.v);
  }
}
