// Answers kept between starts (owner 2026-12-22: the artist's photo, background and description are on the device,
// yet every visit showed them loading). Shown at once as the query's first data, then asked again in the background.
// Small and bounded: a few hundred entries per kind, the oldest go first.
const PREFIX = "hearth.kept.";

type Box<T> = { at: number; v: T };

function read<T>(kind: string): Record<string, Box<T>> {
  try {
    return JSON.parse(localStorage.getItem(PREFIX + kind) ?? "{}") as Record<string, Box<T>>;
  } catch {
    return {};
  }
}

const mem = new Map<string, Record<string, Box<unknown>>>();
function all<T>(kind: string): Record<string, Box<T>> {
  if (!mem.has(kind)) mem.set(kind, read<unknown>(kind));
  return mem.get(kind) as Record<string, Box<T>>;
}

export function kept<T>(kind: string, key: string): T | undefined {
  return all<T>(kind)[key]?.v;
}

const timers = new Map<string, ReturnType<typeof setTimeout>>();
export function keep<T>(kind: string, key: string, v: T, max = 300) {
  const box = all<T>(kind);
  if (JSON.stringify(box[key]?.v) === JSON.stringify(v)) return;
  box[key] = { at: Date.now(), v };
  const keys = Object.keys(box);
  if (keys.length > max) for (const k of keys.sort((a, b) => box[a].at - box[b].at).slice(0, keys.length - max)) delete box[k];
  // written a moment later, once: a page asks for many artists at a time
  clearTimeout(timers.get(kind));
  timers.set(
    kind,
    setTimeout(() => {
      try {
        localStorage.setItem(PREFIX + kind, JSON.stringify(box));
      } catch {
        /* full: it is only a speed-up */
      }
    }, 500),
  );
}
