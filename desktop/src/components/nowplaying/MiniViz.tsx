// Small radial "starburst" visualizer for the player bar: rays from the centre, each ray = a band of the
// spectrum, length = its energy. Accent colour, rounded ends; idles as a calm star when paused.
import { useEffect, useRef } from "react";

import { engine } from "../../player/engine";

const RAYS = 12;

export function MiniViz({ size = 30, playing }: { size?: number; playing: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const opts = useRef({ playing, color: "#999" });
  opts.current.playing = playing;

  useEffect(() => {
    const c = ref.current!;
    const dpr = window.devicePixelRatio || 1;
    c.width = c.height = Math.round(size * dpr);
    const g = c.getContext("2d")!;
    const an = engine.viz;
    const bins = new Uint8Array(an.frequencyBinCount);
    const level = new Float32Array(RAYS);
    // ray i listens to a log-spaced slice of 40 Hz … 12 kHz; rays are interleaved so lows aren't all on one side
    const binHz = engine.ctx.sampleRate / an.fftSize;
    const order = Array.from({ length: RAYS }, (_, i) => (i % 2 ? RAYS - 1 - (i >> 1) : i >> 1));
    const edges = Array.from({ length: RAYS + 1 }, (_, i) => Math.round((40 * Math.pow(12000 / 40, i / RAYS)) / binHz));
    let raf = 0;
    let last = performance.now();
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const { playing, color } = opts.current;
      if (playing) an.getByteFrequencyData(bins);
      for (let r = 0; r < RAYS; r++) {
        const b = order[r];
        let m = 0;
        for (let k = edges[b]; k <= Math.max(edges[b], edges[b + 1]) && k < bins.length; k++) m = Math.max(m, bins[k]);
        const v = playing ? Math.pow(m / 255, 1.6) : 0;
        level[r] += (v - level[r]) * Math.min(1, dt * (v > level[r] ? 22 : 6));
      }
      const W = c.width;
      const cx = W / 2;
      const r0 = W * 0.09;
      const rMax = W * 0.47;
      g.clearRect(0, 0, W, W);
      g.strokeStyle = color;
      g.lineCap = "round";
      g.lineWidth = Math.max(1.5, W * 0.075);
      for (let r = 0; r < RAYS; r++) {
        const a = (r / RAYS) * Math.PI * 2 - Math.PI / 2;
        // idle: a calm star with alternating ray lengths
        const len = r0 + (rMax - r0) * (0.32 + (r % 2 ? 0.1 : 0.22) + level[r] * 0.46);
        g.beginPath();
        g.moveTo(cx + Math.cos(a) * r0, cx + Math.sin(a) * r0);
        g.lineTo(cx + Math.cos(a) * len, cx + Math.sin(a) * len);
        g.stroke();
      }
      if (!playing && level.every((l) => l < 0.002)) {
        cancelAnimationFrame(raf);
        raf = 0;
      }
    };
    raf = requestAnimationFrame(frame);
    const wake = () => {
      if (!raf) raf = requestAnimationFrame(frame);
    };
    // the theme can change live (niri / matugen): re-read the accent now and then
    const readColor = () => (opts.current.color = getComputedStyle(document.documentElement).getPropertyValue("--h-accent").trim() || "#999");
    readColor();
    let n = 0;
    const t = setInterval(() => {
      if (++n % 8 === 0) readColor();
      wake();
    }, 250);
    return () => {
      cancelAnimationFrame(raf);
      clearInterval(t);
    };
  }, [size]);

  return <canvas ref={ref} style={{ width: size, height: size }} />;
}
