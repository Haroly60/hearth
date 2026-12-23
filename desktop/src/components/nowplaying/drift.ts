/** x %, y %, scale: half a round is 48 s, then the same way back */
const PATH = [[-2, -1.5, 1.12], [2, 1, 1.18], [-1, 2, 1.14]] as const;
const HALF_MS = 48_000;

/** Where the background is at this moment (the same way as the CSS animation it replaces: ease-in-out between the points). */
export function driftAt(ms: number): string {
  const r = (ms / HALF_MS) % 2;
  const p = (r > 1 ? 2 - r : r) * 2; // 0…2 along the path
  const i = p >= 1 ? 1 : 0;
  const k = 0.5 - Math.cos(Math.PI * (p - i)) / 2;
  const [x, y, s] = PATH[i].map((v, n) => v + (PATH[i + 1][n] - v) * k);
  return `translate3d(${x.toFixed(3)}%, ${y.toFixed(3)}%, 0) scale(${s.toFixed(5)})`;
}
