// What a «Поток» scene is. FlowStage owns the canvas, the clock, the sound, the colours, the covers and the events;
// a scene only places things and draws them. A new look = a new file with a Scene + one line in SCENES (FlowStage)
// and in the «Вид» option (lib/layout.ts).
import type { Tiles } from "./tiles";
import type { RGB } from "./tones";

export interface Env {
  g: CanvasRenderingContext2D;
  /** css px of the box */
  W: number;
  H: number;
  dpr: number;
  /** s since the last frame; 0 = animations are off: draw the same picture */
  dt: number;
  calm: boolean;
  /** 0 = stopped … 1 = plays, glides between them for a couple of seconds */
  energy: number;
  /** already with the user's strength and switches applied */
  bass: number;
  mid: number;
  high: number;
  level: number;
  /** the bass through a spring: for sizes */
  swell: number;
  /** events, 0…1 each, rise and fall by themselves */
  gather: number;
  flare: number;
  /** the user's «Скорость» and «Размах движений» (1 = as designed) */
  speed: number;
  motion: number;
  fog: boolean;
  glass: boolean;
  dust: boolean;
  /** OKLab: shade, body, light of the mist */
  tones: RGB[];
  /** where the colours are gliding to: for a scene that changes them its own way */
  target: RGB[];
  /** 0…1: the label in the middle is shown («Точки» make room for it) */
  label: number;
  /** OKLab */
  accent: RGB;
  dark: boolean;
  quality: number;
  tiles: Tiles;
  /** share of «new» marks among the tiles (the «Знакомое ↔ Новое» slider) */
  novelty: number;
  /** the cover of what plays now, big; `was` is the one before it, `k` 0…1 how far the change is */
  now: { img: HTMLImageElement | null; was: HTMLImageElement | null; k: number; hash: string | null };
}

export interface Scene {
  draw(e: Env): void;
  /** may tile i change its cover now (nobody sees it, or it is dim)? */
  canSwap(i: number): boolean;
  free(): void;
}

/** the side of the middle, css px: the sphere's diameter; every scene is sized by it */
export const SIZE = { min: 340, max: 1000, fill: 0.94 };
export const stageDiameter = (w: number, h: number) => Math.max(SIZE.min, Math.min(SIZE.max, Math.min(w, h) * SIZE.fill));

export function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);
export const smooth = (a: number, b: number, x: number) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};
export const mixn = (a: number, b: number, k: number) => a + (b - a) * k;

/** sort the tile numbers by depth, far first: the order barely changes between frames, so insertion sort is ~linear */
export function sortByDepth(order: number[], z: Float32Array) {
  for (let i = 1; i < order.length; i++) {
    const v = order[i];
    let j = i - 1;
    while (j >= 0 && z[order[j]] > z[v]) {
      order[j + 1] = order[j];
      j--;
    }
    order[j + 1] = v;
  }
}
