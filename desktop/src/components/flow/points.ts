// What the dot scenes («Волна», «Обложка») share: one draw call of round WebGL points whose place, size and colour come
// from a vertex shader (once per dot, nothing per pixel), the bass of the last two seconds, and a colour that spreads.
import type { Env } from "./scene";
import { type RGB, toRgb } from "./tones";

/** the bass of the last ≈ 2 s, one value per tick; [0] = now */
const HIST = 64;
const TICK = 1 / 30;
export const ringSteps = (seconds: number) => (seconds / TICK).toFixed(3);

/** in front of every vertex shader; it must set `col` (rgb, alpha), `rad` (px of the screen) and gl_Position, then call size() */
const HEAD = `#version 300 es
precision highp float;
in vec2 p;
uniform vec2 half_; uniform float dpr,T,bass,mid,high,level,energy,novel,motion,phase,label,dark;
uniform float hist[${HIST}];
out vec4 col; out float rad;
float h3(vec3 q){ q=fract(q*.1031); q+=dot(q,q.zyx+31.32); return fract((q.x+q.y)*q.z); }
float noise(vec3 q){
  vec3 i=floor(q),f=fract(q); f=f*f*(3.-2.*f);
  return mix(mix(mix(h3(i),h3(i+vec3(1,0,0)),f.x),mix(h3(i+vec3(0,1,0)),h3(i+vec3(1,1,0)),f.x),f.y),
             mix(mix(h3(i+vec3(0,0,1)),h3(i+vec3(1,0,1)),f.x),mix(h3(i+vec3(0,1,1)),h3(i+vec3(1,1,1)),f.x),f.y),f.z);
}
// the bass k ticks ago
float bassAt(float k){ k+=phase; int i=int(k); return i>=${HIST - 1}?0.:mix(hist[i],hist[i+1],fract(k)); }
void size(){ if(rad<=.2) gl_Position=vec4(2.,2.,0.,1.); gl_PointSize=rad*2.+2.; }
`;
const FRAG = `#version 300 es
precision mediump float;
in vec4 col; in float rad; out vec4 o;
void main(){
  float a=col.a*clamp(rad-length(gl_PointCoord-.5)*(rad*2.+2.)+.5,0.,1.);
  o=vec4(col.rgb*a,a);
}`;
const COMMON = ["dpr", "T", "bass", "mid", "high", "level", "energy", "novel", "motion", "phase", "label", "dark"];

export function makePoints(vert: string, uniforms: string[], textures: string[] = []) {
  const cv = document.createElement("canvas");
  const gl = cv.getContext("webgl2", { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false, powerPreference: "low-power" });
  const loc: Record<string, WebGLUniformLocation | null> = {};
  const tex: WebGLTexture[] = [];
  let ok = false;
  if (gl) {
    const prog = gl.createProgram()!;
    const parts = ([[gl.VERTEX_SHADER, HEAD + vert], [gl.FRAGMENT_SHADER, FRAG]] as const).map(([type, src]) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      gl.attachShader(prog, s);
      return s;
    });
    gl.bindAttribLocation(prog, 0, "p");
    gl.linkProgram(prog);
    ok = !!gl.getProgramParameter(prog, gl.LINK_STATUS);
    if (!ok) console.warn("flow points:", gl.getProgramInfoLog(prog), parts.map((s) => gl.getShaderInfoLog(s)).join("\n"));
    else {
      gl.useProgram(prog);
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      for (const n of [...COMMON, ...uniforms, ...textures, "half_", "hist"]) loc[n] = gl.getUniformLocation(prog, n);
      textures.forEach((n, i) => {
        tex.push(gl.createTexture()!);
        gl.uniform1i(loc[n], i);
      });
    }
  }
  const hist = new Float32Array(HIST);
  let acc = 0;
  let key = "";
  let count = 0;
  let novel = -1;
  const alive = () => !!gl && ok && !gl.isContextLost();
  return {
    /** false = no WebGL2, or the video card dropped it: the scene draws its plain picture (plain.ts) */
    alive,
    /** the dots, built again only when `k` changes */
    grid(k: string, make: () => Float32Array) {
      if (k === key || !alive()) return;
      key = k;
      const pts = make();
      count = pts.length / 2;
      gl!.bufferData(gl!.ARRAY_BUFFER, pts, gl!.STATIC_DRAW);
    },
    /** n × n pixels, rgba */
    texture(i: number, n: number, px: Uint8Array) {
      if (!alive()) return;
      gl!.activeTexture(gl!.TEXTURE0 + i);
      gl!.bindTexture(gl!.TEXTURE_2D, tex[i]);
      gl!.texImage2D(gl!.TEXTURE_2D, 0, gl!.RGBA, n, n, 0, gl!.RGBA, gl!.UNSIGNED_BYTE, px);
      for (const f of [gl!.TEXTURE_MIN_FILTER, gl!.TEXTURE_MAG_FILTER]) gl!.texParameteri(gl!.TEXTURE_2D, f, gl!.LINEAR);
      for (const w of [gl!.TEXTURE_WRAP_S, gl!.TEXTURE_WRAP_T]) gl!.texParameteri(gl!.TEXTURE_2D, w, gl!.CLAMP_TO_EDGE);
    },
    draw(e: Env, t: number, values: Record<string, number | RGB>) {
      if (!alive()) return;
      const { W, H, dpr, dt } = e;
      const w = Math.max(1, Math.round(W * dpr));
      const h = Math.max(1, Math.round(H * dpr));
      if (cv.width !== w || cv.height !== h) {
        cv.width = w;
        cv.height = h;
      }
      for (acc += dt; acc >= TICK; acc -= TICK) {
        hist.copyWithin(1, 0);
        hist[0] = e.bass;
      }
      novel = novel < 0 || e.calm ? e.novelty : novel + (e.novelty - novel) * Math.min(1, dt * 3);
      const u: Record<string, number | RGB> = {
        dpr, T: t, bass: e.bass, mid: e.mid, high: e.high, level: e.level, energy: e.energy, novel, motion: e.motion,
        phase: 1 - acc / TICK, label: e.label, dark: e.dark ? 1 : 0, ...values,
      };
      gl!.viewport(0, 0, w, h);
      gl!.clear(gl!.COLOR_BUFFER_BIT);
      for (const [n, v] of Object.entries(u)) {
        if (typeof v === "number") gl!.uniform1f(loc[n], v);
        else {
          const [r, g, b] = toRgb(v);
          gl!.uniform3f(loc[n], r / 255, g / 255, b / 255);
        }
      }
      gl!.uniform2f(loc.half_, W / 2, H / 2);
      gl!.uniform1fv(loc.hist, hist);
      gl!.drawArrays(gl!.POINTS, 0, count);
      e.g.globalAlpha = 1;
      e.g.drawImage(cv, 0, 0, W, H);
    },
    free() {
      gl?.getExtension("WEBGL_lose_context")?.loseContext();
      cv.width = cv.height = 0;
    },
  };
}

/** A change that goes over the picture as a front (`k` 0…1). One that comes while another is on its way waits, and the
 * first one hurries. */
export function makeFront<T>(seconds: number, same: (a: T, b: T) => boolean) {
  const s: { from: T | null; to: T | null; k: number } = { from: null, to: null, k: 1 };
  return {
    s,
    /** true when `from` / `to` are new */
    step(want: T, dt: number, jump: boolean): boolean {
      if (s.to === null || (jump && !same(want, s.to))) {
        s.from = s.to = want;
        s.k = 1;
        return true;
      }
      const other = !same(want, s.to);
      if (s.k < 1) s.k = Math.min(1, s.k + (dt / seconds) * (other ? 4 : 1));
      if (s.k < 1 || !other) return false;
      s.from = s.to;
      s.to = want;
      s.k = 0;
      return true;
    },
  };
}
