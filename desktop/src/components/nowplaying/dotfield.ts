// The «Точки» noise field, shared by the visualizer and the dots at the sides of the «Поток» tab.

/** Slow noise field from a few sines (cheap and smooth): ≈ 0…1 at css-px point (ux, uy), time t in s. */
export function dotNoise(ux: number, uy: number, t: number): number {
  return (
    0.5 +
    0.28 * Math.sin(ux * 0.011 + t * 0.35) * Math.cos(uy * 0.013 - t * 0.27) +
    0.22 * Math.sin((ux - uy) * 0.007 + t * 0.21)
  );
}
