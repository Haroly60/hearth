// «Обложка» (prototype, owner 2026-12-07): the cover of what plays, made of dots: light places are big dots, dark ones
// small. The light also stands out towards the viewer, so the plate has a relief when it sways. The bass goes through it
// in rings; another track's picture comes from the middle. No cover = the app mark. The levels of every cover are
// stretched first: a dark one would be a black square otherwise.
import { coverUrl } from "../../lib/api";
import { LOGO_PARTS } from "../Logo";
import { makeEcho, plainCover } from "./plain";
import { makeFront, makePoints, ringSteps } from "./points";
import { type Scene, stageDiameter } from "./scene";

export const DOTCOVER = {
  /** the plate's side, share of the scene's */
  side: 0.7,
  /** px between dots, and the least / most dots in a row */
  step: 7.5,
  min: 46,
  max: 84,
  /** s for a new picture; s the bass needs from the middle to the corner */
  change: 1.6,
  ring: 0.5,
};
/** px of the picture the dots read. Its own thumbnail size: the same address without CORS may already be in the cache */
const N = 84;

// p: −1…1 across the plate, y up
const VERT = `
uniform float S,step_,k; uniform sampler2D was,now;
void main(){
  float r=length(p)/1.414;
  vec2 uv=vec2(p.x,-p.y)*.5+.5;
  float id=h3(vec3(p*91.,4.)), front=k*1.5-.25+(id-.5)*.12;
  float fresh=1.-smoothstep(front-.1,front+.1,r);
  vec4 a=texture(was,uv),b=texture(now,uv);
  float la=a.a,lb=b.a;
  float lum=mix(la,lb,fresh);
  vec3 c=mix(a.rgb,b.rgb,fresh);
  float pass=k<1.?exp(-pow((r-front)*7.,2.)):0.; // the dots on the front let go for a moment
  float ring=bassAt(r*${ringSteps(DOTCOVER.ring)});
  float ink=mix(1.-lum,lum,dark);
  float v=.1+.9*pow(ink,.85);
  v*=.84+.12*energy+.1*level;
  v*=1.+ring*(.5-.2*r);
  float wake=pow(max(0.,sin(T*(1.2+id*1.8)+id*251.)),12.);
  v+=high*wake*ink*.6*motion;
  // «новое»: the edge of the plate comes apart
  float edge=max(abs(p.x),abs(p.y)), loose=max(0.,novel-.35)*1.5*smoothstep(.72,1.,edge)*step(id,smoothstep(.65,1.1,edge));
  v*=1.-.45*loose; v*=1.-.75*pass;
  v*=mix(1.,smoothstep(.14,.46,length(p*vec2(.8,1.15))),label);
  vec3 q=vec3(p*.5*S,0.);
  q.z=(ink-.5)*S*.085*motion+ring*S*.035+pass*S*.12*(id-.2);
  q.xy+=normalize(p+1e-4)*(loose*S*.11*(.3+id)*(1.+.25*sin(T*.5+id*40.))+pass*S*.02);
  float ya=(.2*sin(T*.21))*motion, pi=(.11*sin(T*.163+1.))*motion;
  q.xz=vec2(cos(ya)*q.x+sin(ya)*q.z,-sin(ya)*q.x+cos(ya)*q.z);
  q.yz=vec2(cos(pi)*q.y+sin(pi)*q.z,-sin(pi)*q.y+cos(pi)*q.z);
  float f=1./(1.-q.z/(S*2.6));
  rad=step_*min(.5*v,.46)*f*dpr; // never touching: it stays a grid, not a white square
  col=vec4(mix(c,vec3(dark),.12*ring+.3*pass),clamp(.35+.75*v,0.,1.));
  gl_Position=vec4(q.xy*f/half_,0.,1.);
  size();
}`;

/** rgb = the colour of a dot (bright: its size carries the light), a = the light, stretched to the whole range */
export function plate(px: Uint8ClampedArray): Uint8Array<ArrayBuffer> {
  const n = px.length / 4;
  const lum = new Float32Array(n);
  for (let i = 0; i < n; i++) lum[i] = (0.2126 * px[i * 4] + 0.7152 * px[i * 4 + 1] + 0.0722 * px[i * 4 + 2]) / 255;
  const sorted = Float32Array.from(lum).sort();
  const lo = sorted[Math.floor(n * 0.03)];
  const span = Math.max(0.12, sorted[Math.floor(n * 0.97)] - lo); // an even picture stays even: its noise is not blown up
  let mean = 0;
  for (let i = 0; i < n; i++) mean += lum[i] = Math.max(0, Math.min(1, (lum[i] - lo) / span));
  mean /= n;
  // the middle light of the picture → about 0.42: neither a few dots nor a solid square
  const g = mean > 0.02 && mean < 0.98 ? Math.max(0.6, Math.min(1.9, Math.log(0.42) / Math.log(mean))) : 1;
  const out = new Uint8Array(new ArrayBuffer(px.length));
  for (let i = 0; i < n; i++) {
    const l = lum[i] ** g;
    const top = Math.max(px[i * 4], px[i * 4 + 1], px[i * 4 + 2], 24);
    const to = 135 + 100 * l;
    for (let j = 0; j < 3; j++) out[i * 4 + j] = Math.min(255, (px[i * 4 + j] / top) * to);
    out[i * 4 + 3] = Math.round(l * 255);
  }
  return out;
}

export function makeDotCover(wake: () => void): Scene {
  const pts = makePoints(VERT, ["S", "step_", "k"], ["was", "now"]);
  const front = makeFront<Uint8Array>(DOTCOVER.change, (a, b) => a === b);
  const c = document.createElement("canvas");
  c.width = c.height = N;
  const g = c.getContext("2d", { willReadFrequently: true })!;
  let hash: string | null | undefined;
  let img: HTMLImageElement | null = null;
  let want: Uint8Array<ArrayBuffer> | null = null;
  let t = 0;
  const echo = makeEcho(DOTCOVER.ring);
  let drawn: Uint8Array | null = null; // without WebGL2: the picture shown and how far it has come out
  let shown = 1;

  const read = (paint: () => void) => {
    g.fillStyle = "#000";
    g.fillRect(0, 0, N, N);
    paint();
    want = plate(g.getImageData(0, 0, N, N).data);
    wake();
  };
  const mark = () =>
    read(() => {
      g.save();
      const k = (N * 0.74) / 950;
      g.translate((N - 580 * k) / 2, N * 0.13);
      g.scale(k, k);
      for (const p of LOGO_PARTS) {
        if (p.kind === "shade") continue;
        g.fillStyle = p.kind === "flame" ? "#dfe6f5" : p.fill;
        g.fill(new Path2D(p.d), "evenodd");
      }
      g.restore();
    });
  const load = (h: string | null) => {
    if (img) img.onload = img.onerror = null;
    img = null;
    if (!h) return mark();
    const im = (img = new Image());
    im.crossOrigin = "anonymous"; // the pixels are read
    im.onload = () => read(() => g.drawImage(im, 0, 0, N, N));
    im.onerror = mark;
    im.src = coverUrl(h, N)!;
  };

  return {
    canSwap: () => true,
    draw(e) {
      if (e.cover !== hash) {
        hash = e.cover;
        load(hash);
      }
      if (!want) return;
      if (!pts.alive()) {
        if (drawn !== want) {
          drawn = want;
          shown = 0;
        }
        shown = e.calm ? 1 : Math.min(1, shown + e.dt / DOTCOVER.change);
        echo.step(e.dt, e.bass);
        return plainCover(e, want, N, echo, shown);
      }
      const S = stageDiameter(e.W, e.H) * DOTCOVER.side;
      const n = Math.round(Math.max(DOTCOVER.min, Math.min(DOTCOVER.max, S / DOTCOVER.step)));
      pts.grid(String(n), () => {
        const out = new Float32Array(n * n * 2);
        for (let i = 0; i < n * n; i++) {
          out[i * 2] = (((i % n) + 0.5) / n) * 2 - 1;
          out[i * 2 + 1] = ((Math.floor(i / n) + 0.5) / n) * 2 - 1;
        }
        return out;
      });
      if (front.step(want, e.dt, e.calm)) {
        pts.texture(0, N, front.s.from!);
        pts.texture(1, N, front.s.to!);
      }
      t += e.dt * e.speed * (0.6 + 0.6 * e.energy);
      pts.draw(e, t, { S: S * (1 + 0.025 * e.swell), step_: S / n, k: front.s.k });
    },
    free() {
      if (img) img.onload = img.onerror = null;
      pts.free();
      c.width = c.height = 0;
    },
  };
}
