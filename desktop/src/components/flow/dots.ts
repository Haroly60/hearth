// «Точки» (prototype, owner 2026-12-07): the page is one grid of dots, and the ball in the middle is made of the same
// dots by their size alone, like a halftone print. No covers, glass or smoke. The bass leaves the middle as rings (every
// dot shows the bass of a moment ago, the farther the older), the highs light up single dots, another track's colour
// spreads from the middle. «Знакомое ↔ Новое»: a smooth whole ball … deep relief and an edge that comes apart.
// One draw call of WebGL points: all the maths is in the vertex shader, once per dot, nothing is computed per pixel.
import { ease } from "./audio";
import { type Env, mixn, type Scene, stageDiameter } from "./scene";
import { type RGB, toRgb } from "./tones";

export const DOTBALL = {
  /** the ball's radius, share of the scene's side; dots from its middle to its edge */
  radius: 0.4,
  across: 27,
  stepMin: 9,
  stepMax: 17,
  /** rad/s */
  spinStopped: 0.06,
  spinPlaying: 0.2,
  /** s the bass needs from the middle to one radius away */
  ringTime: 0.42,
  /** s for a new colour to reach the page's corners */
  colour: 1.9,
};
/** the bass of the last seconds, one value per 1/30 s */
const HIST = 64;
const TICK = 1 / 30;

const VERT = `#version 300 es
precision highp float;
in vec2 p; // css px from the middle, y up
uniform vec2 half_; uniform float R,step_,dpr,T,yaw,mid,high,level,energy,novel,motion,phase,open_,wave,dark;
uniform float hist[${HIST}];
uniform vec3 c0,c1;
out vec4 col; out float rad;
float h3(vec3 q){ q=fract(q*.1031); q+=dot(q,q.zyx+31.32); return fract((q.x+q.y)*q.z); }
float noise(vec3 q){
  vec3 i=floor(q),f=fract(q); f=f*f*(3.-2.*f);
  return mix(mix(mix(h3(i),h3(i+vec3(1,0,0)),f.x),mix(h3(i+vec3(0,1,0)),h3(i+vec3(1,1,0)),f.x),f.y),
             mix(mix(h3(i+vec3(0,0,1)),h3(i+vec3(1,0,1)),f.x),mix(h3(i+vec3(0,1,1)),h3(i+vec3(1,1,1)),f.x),f.y),f.z);
}
float relief(vec3 n){
  float c=cos(yaw),s=sin(yaw); n.xz=vec2(c*n.x+s*n.z,-s*n.x+c*n.z);
  vec3 w=vec3(noise(n*1.3+T*.05),noise(n*1.3+7.-T*.04),noise(n*1.3+13.));
  vec3 q=n*mix(1.5,2.3,novel)+w*(1.+.5*mid*motion)+vec3(0.,T*.06,0.);
  return noise(q)*.68+noise(q*2.1+5.)*.32;
}
// the dots of the sides, as they were on this page
float field(vec2 u,float t){
  return .5+.28*sin(u.x*.011+t*.35)*cos(u.y*.013-t*.27)+.22*sin((u.x-u.y)*.007+t*.21);
}
float bassAt(float r){
  float k=r*${(DOTBALL.ringTime / TICK).toFixed(3)}+phase; int i=int(k);
  if(i>=${HIST - 1}) return 0.;
  return mix(hist[i],hist[i+1],fract(k));
}
void main(){
  float r=length(p)/R; vec2 dir=r>0.?p/(r*R):vec2(0.);
  float id=h3(vec3(p*.37,3.));
  float ring=bassAt(r);
  vec2 at=p; float v;
  float far=length(half_)/R;
  if(r<1.){
    float q=mix(r,sin(r*1.5708),.5); // the grid bulges over the ball
    at=dir*q*R;
    vec3 n=vec3(dir*q,sqrt(max(0.,1.-q*q)));
    vec3 L=normalize(vec3(-.5,.62,.6));
    float a=relief(n),b=relief(normalize(n+L*.22));
    float lam=max(0.,dot(n,L));
    float amp=mix(.75,1.9,novel)*(.7+.3*energy)*mix(.6,1.,min(1.,motion));
    v=.08+.8*lam*lam+(a-b)*amp*(.45+.55*lam)+(a-.5)*.5*amp*lam;
    v+=.2*pow(1.-n.z,3.)*(.4+.6*max(0.,dot(dir,vec2(-.6,.8)))); // light along the edge
    v=max(v,.07)*(.86+.2*energy+.14*level);
    v+=ring*(.42-.14*r);
    // «новое»: the edge comes apart
    v*=1.-novel*.9*smoothstep(.72,1.,r)*step(id,smoothstep(.7,1.05,r));
    v*=mix(1.,smoothstep(.16,.46,length(p*vec2(.82,1.1))/R),open_); // the dots make way for the label
  } else {
    float e=clamp((r-1.06)/(far-1.),0.,1.);
    v=pow(e,1.35)*(.3+.7*field(p,T*.5))*.55;
    v+=ring*.6*exp(-(r-1.)*.8)*(.35+.65*smoothstep(1.,1.25,r));
    float loose=novel*step(.62+.36*smoothstep(1.,1.5,r),id)*exp(-(r-1.)*3.4);
    v=max(v,loose*(.3+.25*noise(vec3(p*.02,T*.25))));
  }
  float wake=pow(max(0.,sin(T*(1.1+id*1.7)+id*251.)),10.);
  v+=high*wake*step(.55,fract(id*17.))*(r<1.?.4:.5)*motion;
  float edge=min(1.,(half_.y-abs(p.y))/70.); // no hard end at the top and the bottom
  v=clamp(v,0.,1.)*max(0.,edge);
  rad=v<.025?0.:min(step_*.45,(.06+.42*pow(v,.75))*step_)*dpr;
  float front=wave*(far+.6)-.3;
  float newer=1.-smoothstep(front-.28,front+.28,r);
  vec3 c=mix(c0,c1,newer);
  float glow=wave<1.?exp(-pow((r-front)*3.2,2.)):0.;
  c=mix(c,vec3(dark),.16*smoothstep(.62,1.,v)+.2*glow);
  col=vec4(c,clamp(.2+.85*v,0.,1.));
  gl_Position=vec4(at/half_,0.,rad>0.?1.:0.);
  if(rad<=0.) gl_Position=vec4(2.,2.,0.,1.);
  gl_PointSize=rad*2.+2.;
}`;
const FRAG = `#version 300 es
precision mediump float;
in vec4 col; in float rad; out vec4 o;
void main(){
  float d=length(gl_PointCoord-.5)*(rad*2.+2.);
  float a=col.a*clamp(rad-d+.5,0.,1.);
  o=vec4(col.rgb*a,a);
}`;

const FLOATS = ["R", "step_", "dpr", "T", "yaw", "mid", "high", "level", "energy", "novel", "motion", "phase", "open_", "wave", "dark"] as const;

/** one clear colour for every dot: the cover's main one, lighter and a little fuller than the smoke's */
const dotColour = (tones: RGB[], dark: boolean): RGB => {
  const [, a, b] = tones[1];
  return [dark ? 0.77 : 0.5, a * 1.35, b * 1.35];
};

export function makeDotBall(): Scene {
  const cv = document.createElement("canvas");
  const gl = cv.getContext("webgl2", { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false, powerPreference: "low-power" });
  const loc: Record<string, WebGLUniformLocation | null> = {};
  let ok = false;
  if (gl) {
    const prog = gl.createProgram()!;
    const parts = ([[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, FRAG]] as const).map(([type, src]) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      gl.attachShader(prog, s);
      return s;
    });
    gl.bindAttribLocation(prog, 0, "p");
    gl.linkProgram(prog);
    ok = !!gl.getProgramParameter(prog, gl.LINK_STATUS);
    if (!ok) console.warn("flow dots:", gl.getProgramInfoLog(prog), parts.map((s) => gl.getShaderInfoLog(s)).join("\n"));
    else {
      gl.useProgram(prog);
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      for (const n of [...FLOATS, "half_", "c0", "c1", "hist"]) loc[n] = gl.getUniformLocation(prog, n);
    }
  }
  const hist = new Float32Array(HIST);
  let acc = 0;
  let t = 30;
  let yaw = 0;
  let spin = DOTBALL.spinStopped;
  let novel = -1;
  let grid = "";
  let count = 0;
  let from: RGB | null = null;
  let to: RGB | null = null;
  let wave = 1;

  const colours = (e: Env) => {
    const want = dotColour(e.target, e.dark);
    if (!to || !from || e.calm) {
      from = to = want;
      wave = 1;
    }
    const other = want.some((v, i) => Math.abs(v - to![i]) > 0.002);
    // a third colour while the second is still on its way: it waits, the second hurries
    if (wave < 1) wave = Math.min(1, wave + (e.dt / DOTBALL.colour) * (other ? 4 : 1));
    if (wave >= 1) {
      from = to;
      if (other) {
        to = want;
        wave = 0;
      }
    }
  };

  return {
    canSwap: () => true,
    draw(e) {
      if (!gl || !ok || gl.isContextLost()) return;
      const { W, H, dpr, dt } = e;
      const w = Math.max(1, Math.round(W * dpr));
      const h = Math.max(1, Math.round(H * dpr));
      if (cv.width !== w || cv.height !== h) {
        cv.width = w;
        cv.height = h;
      }
      const R0 = stageDiameter(W, H) * DOTBALL.radius;
      const step = Math.max(DOTBALL.stepMin, Math.min(DOTBALL.stepMax, R0 / DOTBALL.across));
      const key = `${W}|${H}|${step}`;
      if (key !== grid) {
        grid = key;
        // a dot exactly in the middle: the ball is symmetric
        const nx = Math.ceil(W / 2 / step);
        const ny = Math.ceil(H / 2 / step);
        const pts = new Float32Array((nx * 2 + 1) * (ny * 2 + 1) * 2);
        let o = 0;
        for (let y = -ny; y <= ny; y++)
          for (let x = -nx; x <= nx; x++) {
            pts[o++] = x * step;
            pts[o++] = y * step;
          }
        count = o / 2;
        gl.bufferData(gl.ARRAY_BUFFER, pts, gl.STATIC_DRAW);
      }
      const turn = mixn(DOTBALL.spinStopped, DOTBALL.spinPlaying, e.energy) * e.speed;
      spin += (turn - spin) * ease(dt, 1.4);
      yaw = (yaw + spin * dt) % (Math.PI * 2);
      t += dt * e.speed * (0.45 + 0.55 * e.energy + 0.6 * e.level * e.motion);
      novel = novel < 0 || e.calm ? e.novelty : novel + (e.novelty - novel) * ease(dt, 0.35);
      for (acc += dt; acc >= TICK; acc -= TICK) {
        hist.copyWithin(1, 0);
        hist[0] = e.bass;
      }
      colours(e);
      const breath = 1 + 0.012 * e.motion * (1 - e.energy) * Math.sin(t * 1.9) + 0.03 * e.swell - 0.05 * e.gather;
      const u: Record<(typeof FLOATS)[number], number> = {
        R: R0 * breath, step_: step, dpr, T: t, yaw, mid: e.mid, high: e.high, level: e.level, energy: e.energy, novel, motion: e.motion,
        phase: 1 - acc / TICK, open_: e.label, wave, dark: e.dark ? 1 : 0,
      };
      gl.viewport(0, 0, w, h);
      gl.clear(gl.COLOR_BUFFER_BIT);
      for (const n of FLOATS) gl.uniform1f(loc[n], u[n]);
      gl.uniform2f(loc.half_, W / 2, H / 2);
      gl.uniform1fv(loc.hist, hist);
      for (const [n, c] of [["c0", from!], ["c1", to!]] as const) {
        const [r, g, b] = toRgb(c);
        gl.uniform3f(loc[n], r / 255, g / 255, b / 255);
      }
      gl.drawArrays(gl.POINTS, 0, count);
      e.g.globalAlpha = 1;
      e.g.drawImage(cv, 0, 0, W, H);
    },
    free() {
      gl?.getExtension("WEBGL_lose_context")?.loseContext();
      cv.width = cv.height = 0;
    },
  };
}
