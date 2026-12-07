// The mist of the «Поток» scenes as a real volume: a small WebGL2 buffer, a ray per pixel through a 3D noise texture,
// light from the upper left with self-shadowing. The scenes put the buffer between the far and the near covers.
//  • "ball": smoke inside a glass ball (rays bend a little when they enter it)
//  • "river": a wide current across the page that flows round the middle
// No GPU (or a software one): the soft 2D blobs that were here before. The buffer is small and the number of steps is
// fixed, so the cost does not grow with the window; `setQuality` lowers both when frames come late (FlowStage).
import { toRgb, type RGB } from "./tones";

export type VolumeKind = "ball" | "river";
export interface VolumeState {
  /** s, runs faster with the music: never multiplied by anything, so a change of speed does not jump */
  t: number;
  bass: number;
  mid: number;
  level: number;
  /** 0…1: drawn to the middle (another track) */
  gather: number;
  /** 0…1: a glow from inside (a strong hit) */
  flare: number;
  /** "ball": how far the smoke has turned and how far its core is behind (inertia), rad */
  yaw: number;
  lag: number;
  /** three tones, OKLab: shade, body, light */
  tones: RGB[];
  /** "river": width / height of the picture, radius of the clear middle (share of the height) */
  aspect: number;
  clear: number;
}
export interface Volume {
  readonly cv: HTMLCanvasElement;
  readonly gpu: boolean;
  paint(s: VolumeState): void;
  setQuality(q: number): void;
  free(): void;
}

/** camera distance of the ball in its own radii (the scene keeps the same perspective for the covers) */
export const BALL_CAM = 4.4;
/** the ball's outline in its radii: perspective makes it a little wider than the ball */
export const BALL_EDGE = BALL_CAM / Math.sqrt(BALL_CAM * BALL_CAM - 1);

/** px of the longer side of the buffer and steps along the ray, by quality */
const QUALITY = [
  { ball: 176, river: 208, steps: 10 },
  { ball: 256, river: 320, steps: 13 },
  { ball: 384, river: 448, steps: 18 },
];
export const TOP_QUALITY = QUALITY.length - 1;

const NOISE = 48;
let noiseData: Uint8Array | null = null;

/** Tiling 3D noise, 3 octaves, two independent channels: one texture read in the shader = a finished cloud. */
function noise(): Uint8Array {
  if (noiseData) return noiseData;
  const N = NOISE;
  const out = new Uint8Array(N * N * N * 2);
  const acc = new Float32Array(N * N * N);
  let seed = 20261207;
  const rnd = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
    return (seed >>> 8) / 16777216;
  };
  const fade = (x: number) => x * x * (3 - 2 * x);
  for (let ch = 0; ch < 2; ch++) {
    acc.fill(0);
    for (const [cells, amp] of [[4, 0.54], [8, 0.3], [16, 0.16]]) {
      const grid = Float32Array.from({ length: cells ** 3 }, rnd);
      const i0 = new Int32Array(N);
      const i1 = new Int32Array(N);
      const f = new Float32Array(N);
      for (let i = 0; i < N; i++) {
        const p = (i / N) * cells;
        i0[i] = Math.floor(p);
        i1[i] = (i0[i] + 1) % cells;
        f[i] = fade(p - i0[i]);
      }
      let o = 0;
      for (let z = 0; z < N; z++)
        for (let y = 0; y < N; y++) {
          const a = (i0[z] * cells + i0[y]) * cells;
          const b = (i0[z] * cells + i1[y]) * cells;
          const c = (i1[z] * cells + i0[y]) * cells;
          const d = (i1[z] * cells + i1[y]) * cells;
          const fy = f[y];
          const fz = f[z];
          for (let x = 0; x < N; x++) {
            const p = i0[x];
            const q = i1[x];
            const fx = f[x];
            const lo = (grid[a + p] + (grid[a + q] - grid[a + p]) * fx) * (1 - fy) + (grid[b + p] + (grid[b + q] - grid[b + p]) * fx) * fy;
            const hi = (grid[c + p] + (grid[c + q] - grid[c + p]) * fx) * (1 - fy) + (grid[d + p] + (grid[d + q] - grid[d + p]) * fx) * fy;
            acc[o++] += amp * (lo + (hi - lo) * fz);
          }
        }
    }
    let lo = 1;
    let hi = 0;
    for (const v of acc) {
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    for (let i = 0; i < acc.length; i++) out[i * 2 + ch] = Math.round(((acc[i] - lo) / (hi - lo)) * 255);
  }
  return (noiseData = out);
}

const VERT = `#version 300 es
in vec2 p; out vec2 uv; void main(){ uv=p; gl_Position=vec4(p,0.,1.); }`;

const HEAD = `#version 300 es
precision highp float; precision highp sampler3D;
in vec2 uv; out vec4 o;
uniform sampler3D N;
uniform float T,bass,mid,level,gather,flare,yaw,lag,aspect,clear;
uniform vec3 c0,c1,c2;
uniform int steps;
const vec3 L=vec3(-.52,.68,.52);
float hash(vec2 p){ vec3 q=fract(vec3(p.xyx)*.1031); q+=dot(q,q.yzx+33.33); return fract((q.x+q.y)*q.z); }
vec2 rot(vec2 v,float a){ float c=cos(a),s=sin(a); return vec2(c*v.x+s*v.y,-s*v.x+c*v.y); }
// one step of the march: colour by the light that reaches the point, front to back
void add(inout vec4 acc,float d,float behind,float tone,float ds,float glow){
  float lit=clamp(.44+(d-behind)*1.5,0.,1.);
  vec3 c=mix(c0,c1,smoothstep(.08,.6,lit+tone*.35));
  c=mix(c,c2,smoothstep(.5,1.,lit)*(.55+.3*level)+glow);
  float a=1.-exp(-d*ds);
  acc.rgb+=(1.-acc.a)*a*c; acc.a+=(1.-acc.a)*a;
}
void put(vec4 acc){
  float n=(hash(gl_FragCoord.xy+17.)-.5)/255.; // breaks the 8-bit bands
  o=vec4(acc.rgb+n*acc.a,acc.a);
}
`;

const BALL = `${HEAD}
const float CAM=${BALL_CAM.toFixed(4)}; const float EDGE=${BALL_EDGE.toFixed(5)};
float dens(vec3 p,out float tone){
  float r=length(p);
  p.yz=rot(p.yz,.22);
  p.xz=rot(p.xz,yaw-lag*(1.-r)); // the core turns behind the rim
  p*=1.-.13*bass*(1.-r*r);       // a hit pushes the smoke outwards from the middle
  vec3 w=textureLod(N,p*.27+vec3(T*.011,-T*.017,T*.007),1.).rgr-.5;
  vec3 q=p+w*(.8+.55*mid);
  vec2 s=textureLod(N,q*.46+vec3(-T*.009,T*.013,0.),.6).rg;
  tone=s.g;
  float n=s.r+.42*(textureLod(N,q*1.35+vec3(0.,T*.02,T*.012),1.5).g-.5);
  float rr=r*(1.+.85*gather);
  float body=smoothstep(1.,.5,rr);
  float th=.47-.07*bass-.04*level-.1*gather;
  return smoothstep(th,th+.27,n)*body*(1.15+.3*bass+.5*gather)+.035*body;
}
void main(){
  vec2 q=uv*EDGE;
  vec3 ro=vec3(0.,0.,CAM),rd=normalize(vec3(q,-CAM));
  float b=dot(ro,rd),h=b*b-(CAM*CAM-1.);
  if(h<=0.){ o=vec4(0.); return; }
  vec3 p=ro+rd*(-b-sqrt(h));
  vec3 dir=refract(rd,normalize(p),1./1.16);
  float len=-2.*dot(p,dir),ds=len/float(steps);
  p+=dir*ds*(.32+.36*hash(gl_FragCoord.xy));
  vec4 acc=vec4(0.);
  for(int i=0;i<steps;i++){
    float t1,t2; float d=dens(p,t1);
    if(d>.012){
      float behind=dens(p+L*.2,t2);
      float g=flare*.7*exp(-dot(p,p)*3.5);
      add(acc,d,behind,t1-.5,ds*3.6,g);
      if(acc.a>.97) break;
    }
    p+=dir*ds;
  }
  put(acc*smoothstep(0.,.12,h/((1.-1./(CAM*CAM))*CAM*CAM*.06)));
}`;

const RIVER = `${HEAD}
// x to the right in heights, y up (-.5…+.5), z to the viewer
float dens(vec3 p,out float tone){
  float around=exp(-p.x*p.x/(clear*clear*4.5));
  float mid0=.1*sin(p.x*1.55-T*.045+p.z*.7)+.045*sin(p.x*3.3+T*.06);
  float y=p.y-mid0*(1.-.6*around);
  // the current parts before the middle and closes behind it: squeezed above and below, thin inside
  float yy=y/(1.+clear*1.5*around/(abs(y)+.12));
  float wide=.24+.05*sin(p.x*1.1+1.7+T*.03)+.05*bass-.07*gather;
  vec2 m=vec2(p.x*.62,y)/clear;
  float band=exp(-yy*yy/(wide*wide))*mix(.2,1.,smoothstep(.25,1.5,dot(m,m)));
  vec3 q=vec3(p.x*.42+T*.032,mix(y,yy,.5)*.95,p.z*.5);
  vec3 w=textureLod(N,q*.42+vec3(0.,-T*.008,T*.006),1.).rgr-.5;
  q+=w*(.34+.34*mid);
  vec2 s=textureLod(N,q*.95+vec3(T*.006,0.,T*.009),.6).rg;
  tone=s.g;
  float n=s.r+.42*(textureLod(N,q*2.7+vec3(T*.014,T*.007,0.),1.5).g-.5);
  float th=.45-.07*bass-.04*level;
  return smoothstep(th,th+.3,n)*band*(1.15+.35*bass);
}
void main(){
  vec2 q=uv*.5*vec2(aspect,1.);
  vec3 rd=normalize(vec3(q,-1.5)),p=vec3(q,0.)-rd*.42;
  float ds=1./float(steps);
  p+=rd*ds*(.32+.36*hash(gl_FragCoord.xy));
  vec4 acc=vec4(0.);
  for(int i=0;i<steps;i++){
    float t1,t2; float d=dens(p,t1);
    if(d>.012){
      float behind=dens(p+L*.085,t2);
      vec2 e=p.xy-vec2(sin(T*.05)*aspect*.3,.03);
      add(acc,d,behind,t1-.5,ds*4.2,flare*.6*exp(-dot(e,e)*7.));
      if(acc.a>.97) break;
    }
    p+=rd*ds;
  }
  // no hard edge where the picture ends
  float edge=smoothstep(1.,.6,abs(uv.y))*smoothstep(1.06,.9,abs(uv.x));
  put(acc*edge*.86);
}`;

const UNI = ["T", "bass", "mid", "level", "gather", "flare", "yaw", "lag", "aspect", "clear"] as const;

function gpuVolume(kind: VolumeKind): Volume | null {
  const cv = document.createElement("canvas");
  const gl = cv.getContext("webgl2", {
    alpha: true,
    premultipliedAlpha: true,
    antialias: false,
    depth: false,
    stencil: false,
    powerPreference: "low-power",
    failIfMajorPerformanceCaveat: true, // a software GPU is slower than the 2D blobs
  });
  if (!gl) return null;
  const drop = () => {
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    cv.width = cv.height = 0;
  };
  const shader = (type: number, src: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    return s;
  };
  const prog = gl.createProgram()!;
  const parts = [shader(gl.VERTEX_SHADER, VERT), shader(gl.FRAGMENT_SHADER, kind === "ball" ? BALL : RIVER)];
  for (const s of parts) gl.attachShader(prog, s);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    console.warn("flow volume:", gl.getProgramInfoLog(prog), parts.map((s) => gl.getShaderInfoLog(s)).join("\n"));
    drop();
    return null;
  }
  gl.useProgram(prog);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const at = gl.getAttribLocation(prog, "p");
  gl.enableVertexAttribArray(at);
  gl.vertexAttribPointer(at, 2, gl.FLOAT, false, 0, 0);
  gl.bindTexture(gl.TEXTURE_3D, gl.createTexture());
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.texImage3D(gl.TEXTURE_3D, 0, gl.RG8, NOISE, NOISE, NOISE, 0, gl.RG, gl.UNSIGNED_BYTE, noise());
  gl.generateMipmap(gl.TEXTURE_3D); // the fine samples read a softer level: detail smaller than a step is only grain
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(gl.TEXTURE_3D, k, gl.REPEAT);
  const loc = Object.fromEntries([...UNI, "c0", "c1", "c2", "steps"].map((n) => [n, gl.getUniformLocation(prog, n)]));
  let q = QUALITY[TOP_QUALITY];
  return {
    cv,
    gpu: true,
    paint(s) {
      const w = kind === "ball" ? q.ball : q.river;
      const h = kind === "ball" ? w : Math.max(32, Math.round(w / Math.max(1, s.aspect)));
      if (cv.width !== w || cv.height !== h) {
        cv.width = w;
        cv.height = h;
      }
      gl.viewport(0, 0, w, h);
      for (const n of UNI) gl.uniform1f(loc[n], n === "T" ? s.t : s[n]);
      s.tones.forEach((c, i) => {
        const [r, g, b] = toRgb(c);
        gl.uniform3f(loc[`c${i}`], r / 255, g / 255, b / 255);
      });
      gl.uniform1i(loc.steps, q.steps);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
    setQuality(n) {
      q = QUALITY[Math.max(0, Math.min(TOP_QUALITY, n))];
    },
    free: drop,
  };
}

/** The mist without a GPU: soft blobs on slow orbits in a tiny buffer. */
function softVolume(kind: VolumeKind): Volume {
  const cv = document.createElement("canvas");
  const H = 96;
  cv.width = cv.height = H;
  const g = cv.getContext("2d")!;
  const n = kind === "ball" ? 5 : 8;
  return {
    cv,
    gpu: false,
    paint(s) {
      const W = kind === "ball" ? H : Math.round(H * Math.max(1, s.aspect));
      if (cv.width !== W) cv.width = W;
      const t = s.t * 0.6;
      g.globalCompositeOperation = "source-over";
      g.clearRect(0, 0, W, H);
      for (let i = 0; i < n; i++) {
        const c = toRgb(s.tones[i % 3]).join(",");
        const near = 1 - 0.55 * s.gather;
        const x = kind === "ball" ? W * (0.5 + 0.24 * near * Math.sin(t * (0.21 + 0.05 * i) + i * 1.9)) : W * (((((i + 0.5) / n - t * 0.012) % 1) + 1) % 1);
        const y = H * (0.5 + (kind === "ball" ? 0.22 : 0.14) * near * Math.cos(t * (0.17 + 0.04 * i) + i * 1.3));
        const r = H * (kind === "ball" ? 0.3 : 0.42) * (1 + 0.16 * (i % 3)) * (1 + 0.2 * s.bass);
        const a = 0.5 + 0.25 * s.bass + 0.15 * s.flare;
        const grd = g.createRadialGradient(x, y, 0, x, y, r);
        grd.addColorStop(0, `rgba(${c},${a.toFixed(3)})`);
        grd.addColorStop(0.5, `rgba(${c},${(a * 0.4).toFixed(3)})`);
        grd.addColorStop(1, `rgba(${c},0)`);
        g.fillStyle = grd;
        g.fillRect(0, 0, W, H);
      }
      g.globalCompositeOperation = "destination-in";
      const m = kind === "ball" ? g.createRadialGradient(W / 2, H / 2, H * 0.28, W / 2, H / 2, H / 2) : g.createLinearGradient(0, 0, 0, H);
      if (kind === "ball") m.addColorStop(0, "#000");
      else {
        m.addColorStop(0, "rgba(0,0,0,0)");
        m.addColorStop(0.5, "#000");
      }
      m.addColorStop(1, "rgba(0,0,0,0)");
      g.fillStyle = m;
      g.fillRect(0, 0, W, H);
    },
    setQuality() {},
    free() {
      cv.width = cv.height = 0;
    },
  };
}

export function makeVolume(kind: VolumeKind): Volume {
  let v = gpuVolume(kind) ?? softVolume(kind);
  let gone = false;
  const watch = () =>
    v.cv.addEventListener("webglcontextlost", () => {
      if (gone || !v.gpu) return;
      v = softVolume(kind); // the driver restarted / the GPU went away: go on without it
    });
  watch();
  return {
    get cv() {
      return v.cv;
    },
    get gpu() {
      return v.gpu;
    },
    paint: (s) => v.paint(s),
    setQuality: (q) => v.setQuality(q),
    free() {
      gone = true;
      v.free();
    },
  };
}
