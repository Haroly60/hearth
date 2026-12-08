// «Волна» (prototype, owner 2026-12-07): a sea of dots that goes to the horizon, the label in the empty sky over it.
// The bass raises the swell at the viewer's feet and the rise runs away to the horizon; the mids make it choppy, the
// highs glint on the crests. Another track's colour comes in the same way. «Новое» = a rougher sea.
import { makeEcho, plainWave } from "./plain";
import { makeFront, makePoints, ringSteps } from "./points";
import type { Scene } from "./scene";
import type { RGB } from "./tones";

export const WAVE = {
  /** the horizon and the label, shares of the height from the top */
  horizon: 0.4,
  label: 0.2,
  /** rows of dots, and px between the dots of the nearest one */
  rows: 84,
  step: 17,
  /** how far the horizon is in distances of the nearest row */
  far: 9,
  /** …and where the sea begins: under the lower edge, so a high swell does not lift it into sight */
  near: 0.62,
  /** s the bass needs to the horizon; s for a new colour */
  run: 2,
  colour: 1.8,
};

// p.x: px across the nearest row, p.y: 0 near … 1 far
const VERT = `
uniform float k; uniform vec3 c0,c1;
const float FAR=${WAVE.far.toFixed(1)},NEAR=${WAVE.near.toFixed(2)};
float sea(vec2 q,float a){
  float w=noise(vec3(q*.5,T*.05))*2.2;
  float s=.5+.5*sin(q.y*1.15+q.x*.42-T*.62+w*1.6);
  float s2=.5+.5*sin(q.y*.7-q.x*.8-T*.41+w);
  float h=pow(s,1.7)*.62+s2*.38;
  h+=(noise(vec3(q*mix(1.7,2.6,novel),T*.34))-.5)*(.22+.5*novel+.55*mid)*motion;
  return h*a;
}
void main(){
  float z=NEAR*pow(FAR/NEAR,p.y);
  float conv=pow(z,-.62);               // columns come together, but not so far that the horizon is a solid line
  float sx=p.x*conv;
  vec2 q=vec2(p.x/190.*pow(z,.38),z*1.5);
  float run=bassAt(p.y*${ringSteps(WAVE.run)});
  float amp=(.34+.2*energy+.18*level)*mix(.7,1.,min(1.,motion))+.95*run*mix(1.,.55,p.y);
  float h=sea(q,amp),e=.16;
  float dz=(sea(q+vec2(0.,e),amp)-h)/e, dx=(sea(q+vec2(e,0.),amp)-h)/e;
  float H=half_.y*2., hor=H*${WAVE.horizon.toFixed(3)};
  float down=H-hor;
  float y=hor+(1.12*down-h*down*.34)/z-1.12*down/FAR; // px from the top; the far row lies on the horizon
  // the slope that faces the viewer is lit, the back of a wave hides
  float face=smoothstep(-1.1,.5,dz*1.0+.25);
  float crest=clamp(h/max(amp,.2),0.,1.);
  float lit=clamp(.16+.62*crest*crest+.3*dx+.22*run,0.,1.);
  float v=lit*mix(.25,1.,face);
  float id=h3(vec3(p.x*.31,p.y*97.,2.));
  float wake=pow(max(0.,sin(T*(1.3+id*1.9)+id*251.)),12.);
  v=clamp(v+high*wake*crest*1.1*motion,0.,1.);
  float fade=smoothstep(1.,.72,p.y)*smoothstep(0.,60.,H-y);
  rad=(.5+${(WAVE.step * 0.36).toFixed(2)}*pow(v,.8)*pow(z,-.6))*dpr;
  float front=k*1.5-.25, newer=1.-smoothstep(front-.2,front+.2,p.y);
  vec3 c=mix(c0,c1,newer);
  c=mix(c,vec3(dark),.28*smoothstep(.6,1.,v));
  col=vec4(c,clamp(.1+.95*v,0.,1.)*fade);
  gl_Position=vec4(sx/half_.x,1.-y/half_.y,0.,1.);
  if(fade<=0.||abs(sx)>half_.x+20.) rad=0.;
  size();
}`;

export function makeWave(): Scene {
  const pts = makePoints(VERT, ["k", "c0", "c1"]);
  const front = makeFront<RGB>(WAVE.colour, (a, b) => a.every((v, i) => Math.abs(v - b[i]) < 0.002));
  const echo = makeEcho(WAVE.run);
  let t = 30;
  return {
    canSwap: () => true,
    draw(e) {
      if (!pts.alive()) {
        echo.step(e.dt, e.bass);
        t += e.dt * e.speed * (0.5 + 0.5 * e.energy);
        const [, a, b] = e.tones[1];
        return plainWave(e, t, [e.dark ? 0.76 : 0.5, a * 1.35, b * 1.35], WAVE, echo);
      }
      pts.grid(`${Math.round(e.W)}`, () => {
        // the nearest row is as wide as the page; the far ones need more columns to reach its sides
        const half = Math.ceil(((e.W / 2) * WAVE.far ** 0.62) / WAVE.step);
        const out: number[] = [];
        for (let r = WAVE.rows - 1; r >= 0; r--) {
          const y = r / (WAVE.rows - 1);
          const reach = (e.W / 2 + 20) * (WAVE.near * (WAVE.far / WAVE.near) ** y) ** 0.62;
          for (let c = -half; c <= half; c++) {
            const x = (c + (r % 2) * 0.5) * WAVE.step;
            if (Math.abs(x) <= reach) out.push(x, y);
          }
        }
        return new Float32Array(out);
      });
      t += e.dt * e.speed * (0.5 + 0.5 * e.energy + 0.6 * e.level * e.motion);
      const [, a, b] = e.target[1];
      front.step([e.dark ? 0.76 : 0.5, a * 1.35, b * 1.35], e.dt, e.calm);
      pts.draw(e, t, { k: front.s.k, c0: front.s.from!, c1: front.s.to! });
    },
    free: pts.free,
  };
}
