// Nabla home page: the workbench as an object in space, with a flow computed while you look.
//
// The flow is a small solver of its own on the graphics card (transport, a pressure solve and a
// projection, as in Nabla's first stage, but on 384 × 192 cells with far simpler numerics):
// the inclined plate of `cases/incomp/karman.case` in a channel. It is a stand-in for the page,
// not Nabla. Three.js (vendor/three) draws the scene; the scroll position moves it through four
// states: the window, the flow alone, its layers apart, speed as a surface.
import * as THREE from 'three';

const page = document.documentElement;
const one = (sel) => document.querySelector(sel);
const all = (sel) => Array.from(document.querySelectorAll(sel));
const still = window.matchMedia('(prefers-reduced-motion: reduce)');

// ---------------------------------------------------------------- copying a command
// Without the clipboard of the browser (a page not served over https), the older way through a
// selection.
const said = one('#said');
const copyText = async (text) => {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.cssText = 'position: fixed; top: 0; left: 0; opacity: 0';
    document.body.append(area);
    area.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    area.remove();
    return ok;
  }
};
all('.cmd-copy').forEach((button) => button.addEventListener('click', async () => {
  if (await copyText(button.dataset.copy)) {
    button.classList.add('done');
    said.textContent = 'Copied';
    setTimeout(() => {
      button.classList.remove('done');
      said.textContent = '';
    }, 1600);
  }
}));

// ---------------------------------------------------------------- the flow
const NX = 384, NY = 192, DYE_X = 1024, DYE_Y = 512, STEP = 1 / 60;
const INFLOW = 70; // cells per second
const ANGLE = 0.6, HALF = 0.13, RADIUS = 0.018; // the plate, in channel heights

// What every shader knows: the grid, the plate and the two fields.
const shared = {
  uTexel: { value: new THREE.Vector2(1 / NX, 1 / NY) },
  uBody: { value: new THREE.Vector2(0.24, 0.5) },
  uBodyVel: { value: new THREE.Vector2() },
  uVel: { value: null },
  uDye: { value: null },
  uLens: { value: new THREE.Vector4(1, 0, 0, 0) },
};

const BODY = /* glsl */ `
uniform vec2 uTexel;
uniform vec2 uBody;
uniform vec2 uBodyVel;
const vec2 DOM = vec2(2.0, 1.0);
const float INFLOW = ${INFLOW.toFixed(1)};
// Distance to the plate: a segment with round ends, turned by ANGLE from the upright.
float sdBody(vec2 uv) {
  vec2 p = (uv - uBody) * DOM;
  float c = ${Math.cos(ANGLE).toFixed(6)}, s = ${Math.sin(ANGLE).toFixed(6)};
  p = vec2(c * p.x + s * p.y, -s * p.x + c * p.y);
  p.y -= clamp(p.y, -${HALF.toFixed(3)}, ${HALF.toFixed(3)});
  return length(p) - ${RADIUS.toFixed(3)};
}
// The boundary: the plate moves as a body, the left edge blows, the walls let the flow slide.
vec2 bound(vec2 v, vec2 uv) {
  if (sdBody(uv) < 0.0) return uBodyVel;
  if (uv.x < 2.5 * uTexel.x) return vec2(INFLOW, 0.0);
  if (uv.y < 1.5 * uTexel.y || uv.y > 1.0 - 1.5 * uTexel.y) v.y = 0.0;
  return v;
}`;

const QUAD = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

const simPass = (fragment, uniforms = {}) => new THREE.ShaderMaterial({
  vertexShader: QUAD,
  fragmentShader: `precision highp float;\nvarying vec2 vUv;\n${BODY}\n${fragment}`,
  uniforms: { uTexel: shared.uTexel, uBody: shared.uBody, uBodyVel: shared.uBodyVel, ...uniforms },
  depthTest: false,
  depthWrite: false,
});

const advectVel = simPass(/* glsl */ `
uniform sampler2D uVel;
uniform float uDt;
void main() {
  vec2 from = vUv - uDt * texture2D(uVel, vUv).xy * uTexel;
  gl_FragColor = vec4(bound(texture2D(uVel, from).xy, vUv), 0.0, 1.0);
}`, { uVel: { value: null }, uDt: { value: STEP } });

const curlPass = simPass(/* glsl */ `
uniform sampler2D uVel;
void main() {
  float l = texture2D(uVel, vUv - vec2(uTexel.x, 0.0)).y, r = texture2D(uVel, vUv + vec2(uTexel.x, 0.0)).y;
  float b = texture2D(uVel, vUv - vec2(0.0, uTexel.y)).x, t = texture2D(uVel, vUv + vec2(0.0, uTexel.y)).x;
  gl_FragColor = vec4(r - l - t + b, 0.0, 0.0, 1.0);
}`, { uVel: { value: null } });

// Keeps the vortices the coarse advection would smear out, and takes the push of the pointer.
const forcePass = simPass(/* glsl */ `
uniform sampler2D uVel;
uniform sampler2D uCurl;
uniform float uDt;
uniform float uKeep;
uniform vec2 uAt;
uniform vec2 uPush;
void main() {
  float l = texture2D(uCurl, vUv - vec2(uTexel.x, 0.0)).x, r = texture2D(uCurl, vUv + vec2(uTexel.x, 0.0)).x;
  float b = texture2D(uCurl, vUv - vec2(0.0, uTexel.y)).x, t = texture2D(uCurl, vUv + vec2(0.0, uTexel.y)).x;
  float c = texture2D(uCurl, vUv).x;
  vec2 f = 0.5 * vec2(abs(t) - abs(b), abs(r) - abs(l));
  f /= length(f) + 0.0001;
  f *= uKeep * c;
  f.y *= -1.0;
  vec2 v = texture2D(uVel, vUv).xy + f * uDt;
  vec2 d = (vUv - uAt) * DOM;
  v += uPush * exp(-dot(d, d) / 0.0016);
  gl_FragColor = vec4(bound(v, vUv), 0.0, 1.0);
}`, { uVel: { value: null }, uCurl: { value: null }, uDt: { value: STEP }, uKeep: { value: 0.8 }, uAt: { value: new THREE.Vector2() }, uPush: { value: new THREE.Vector2() } });

const divergencePass = simPass(/* glsl */ `
uniform sampler2D uVel;
void main() {
  float l = texture2D(uVel, vUv - vec2(uTexel.x, 0.0)).x, r = texture2D(uVel, vUv + vec2(uTexel.x, 0.0)).x;
  float b = texture2D(uVel, vUv - vec2(0.0, uTexel.y)).y, t = texture2D(uVel, vUv + vec2(0.0, uTexel.y)).y;
  gl_FragColor = vec4(0.5 * (r - l + t - b), 0.0, 0.0, 1.0);
}`, { uVel: { value: null } });

// One Jacobi sweep. A solid neighbour gives the cell's own pressure back; the right edge is open.
const NEIGHBOURS = /* glsl */ `
  vec2 dx = vec2(uTexel.x, 0.0), dy = vec2(0.0, uTexel.y);
  float c = texture2D(uP, vUv).x * uScale;
  float l = sdBody(vUv - dx) < 0.0 ? c : texture2D(uP, vUv - dx).x * uScale;
  float r = sdBody(vUv + dx) < 0.0 ? c : texture2D(uP, vUv + dx).x * uScale;
  float b = sdBody(vUv - dy) < 0.0 ? c : texture2D(uP, vUv - dy).x * uScale;
  float t = sdBody(vUv + dy) < 0.0 ? c : texture2D(uP, vUv + dy).x * uScale;`;
const pressurePass = simPass(/* glsl */ `
uniform sampler2D uP;
uniform sampler2D uDiv;
uniform float uScale;
void main() {
  ${NEIGHBOURS}
  float p = (l + r + b + t - texture2D(uDiv, vUv).x) * 0.25;
  if (vUv.x > 1.0 - 1.5 * uTexel.x) p = 0.0;
  gl_FragColor = vec4(p, 0.0, 0.0, 1.0);
}`, { uP: { value: null }, uDiv: { value: null }, uScale: { value: 1 } });

const projectPass = simPass(/* glsl */ `
uniform sampler2D uP;
uniform sampler2D uVel;
const float uScale = 1.0;
void main() {
  ${NEIGHBOURS}
  vec2 v = texture2D(uVel, vUv).xy - 0.5 * vec2(r - l, t - b);
  gl_FragColor = vec4(bound(v, vUv), 0.0, 1.0);
}`, { uP: { value: null }, uVel: { value: null } });

// What the lenses show is carried with the flow: broad streaks (under water's vorticity), thin
// lines (air), and heat that the plate gives off (fire).
const STREAKS = /* glsl */ `
vec2 streaks(float y) {
  return vec2(smoothstep(0.35, 0.65, 0.5 + 0.5 * sin(y * 6.2832 * 7.0)), pow(0.5 + 0.5 * sin(y * 6.2832 * 34.0), 3.0));
}`;
const advectDye = simPass(/* glsl */ `
uniform sampler2D uVel;
uniform sampler2D uDye;
uniform float uDt;
${STREAKS}
void main() {
  vec2 from = vUv - uDt * texture2D(uVel, vUv).xy * uTexel;
  vec4 d = texture2D(uDye, from) * vec4(1.0, 1.0, 0.9955, 1.0);
  if (vUv.x < 0.012) d.rg = streaks(vUv.y);
  float sd = sdBody(vUv);
  d.b = min(d.b + exp(-max(sd, 0.0) * 90.0) * 14.0 * uDt, 1.3);
  if (sd < 0.0) d = vec4(0.0);
  gl_FragColor = d;
}`, { uVel: { value: null }, uDye: { value: null }, uDt: { value: STEP } });

// Where the flow starts: the channel blows from end to end and the streaks already cross it, so
// only the wake of the plate has to grow before the first picture.
const startVel = simPass(/* glsl */ `
void main() {
  gl_FragColor = vec4(bound(vec2(INFLOW, 0.0), vUv), 0.0, 1.0);
}`);
const startDye = simPass(/* glsl */ `
${STREAKS}
void main() {
  gl_FragColor = sdBody(vUv) < 0.0 ? vec4(0.0) : vec4(streaks(vUv.y), 0.0, 1.0);
}`);

// ---------------------------------------------------------------- how a lens colours the flow
const LENS = /* glsl */ `
uniform sampler2D uVel;
uniform sampler2D uDye;
uniform vec4 uLens;
vec3 ramp(vec3 hue, float t) {
  t = clamp(t, 0.0, 1.0);
  return hue * pow(t, 1.25) + vec3(0.6) * pow(t, 5.0);
}
vec3 flame(float t) {
  t = clamp(t, 0.0, 1.0);
  return vec3(smoothstep(0.0, 0.42, t), smoothstep(0.22, 0.85, t) * 0.62, smoothstep(0.72, 1.0, t) * 0.5);
}
float spin(vec2 uv) {
  vec2 e = uTexel * 2.5;
  float l = texture2D(uVel, uv - vec2(e.x, 0.0)).y, r = texture2D(uVel, uv + vec2(e.x, 0.0)).y;
  float b = texture2D(uVel, uv - vec2(0.0, e.y)).x, t = texture2D(uVel, uv + vec2(0.0, e.y)).x;
  return abs(r - l - t + b) / INFLOW;
}
vec3 lens(vec2 uv) {
  vec4 d = texture2D(uDye, uv);
  float speed = length(texture2D(uVel, uv).xy) / INFLOW;
  float w = spin(uv);
  vec3 c = vec3(0.012, 0.014, 0.018);
  // water shows vorticity: the shear layers and the vortices they roll up into, over dim streaks
  c += uLens.x * ramp(vec3(0.133, 0.89, 0.949), d.r * 0.44 + min(w * 1.2, 1.0) * 0.7);
  c += uLens.y * ramp(vec3(0.243, 0.949, 0.647), d.g * 1.25 + max(speed - 1.05, 0.0) * 0.5);
  c += uLens.z * flame(d.b);
  c += uLens.w * ramp(vec3(1.0, 0.31, 0.56), w * 1.15);
  return c;
}`;

const layer = (vertex, fragment, uniforms = {}, options = {}) => new THREE.ShaderMaterial({
  vertexShader: vertex,
  fragmentShader: `precision highp float;\nvarying vec2 vUv;\n${BODY}\n${fragment}`,
  uniforms: { uTexel: shared.uTexel, uBody: shared.uBody, uBodyVel: shared.uBodyVel, ...uniforms },
  ...options,
});

const FLAT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

// The field. With uRelief it rises: its height is the speed of the flow.
const fieldMaterial = layer(/* glsl */ `
uniform sampler2D uVel;
uniform vec2 uTexel;
uniform float uRelief;
varying vec2 vUv;
float speedAt(vec2 at) { return length(texture2D(uVel, at).xy) / ${INFLOW.toFixed(1)}; }
void main() {
  vUv = uv;
  // a little smoothing, so single cells do not stand up as needles; level where the flow leaves
  vec2 e = uTexel * 3.0;
  float h = (2.0 * speedAt(uv) + speedAt(uv + vec2(e.x, 0.0)) + speedAt(uv - vec2(e.x, 0.0)) + speedAt(uv + vec2(0.0, e.y)) + speedAt(uv - vec2(0.0, e.y))) / 6.0;
  h = mix(1.0, h, smoothstep(1.0, 0.9, uv.x));
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position.xy, position.z + uRelief * h * 1.15, 1.0);
}`, /* glsl */ `
${LENS}
uniform float uRelief;
uniform float uApart;
float height(vec2 uv) { return mix(1.0, length(texture2D(uVel, uv).xy) / INFLOW, smoothstep(1.0, 0.9, uv.x)); }
void main() {
  vec3 c = lens(vUv);
  float sd = sdBody(vUv);
  c = mix(c, vec3(0.03), smoothstep(0.0, -fwidth(sd), sd));
  if (uRelief > 0.001) {
    vec2 e = uTexel * 2.0;
    float hx = height(vUv + vec2(e.x, 0.0)) - height(vUv - vec2(e.x, 0.0));
    float hy = height(vUv + vec2(0.0, e.y)) - height(vUv - vec2(0.0, e.y));
    vec3 n = normalize(vec3(-hx * 5.0, -hy * 5.0, 1.0));
    float light = 0.5 + 0.5 * max(dot(n, normalize(vec3(-0.45, 0.55, 0.7))), 0.0);
    float h = height(vUv) * 9.0;
    float iso = 1.0 - smoothstep(0.0, fwidth(h) * 1.4, abs(fract(h) - 0.5));
    c = mix(c, c * light + vec3(0.05) + iso * 0.16, uRelief);
  }
  // apart, the dark of the field is glass: the mesh behind it shows between the bands
  float body = clamp(max(c.r, max(c.g, c.b)) * 3.0, 0.0, 1.0);
  gl_FragColor = vec4(c, mix(1.0, 0.06 + 0.94 * body, uApart));
}`, { uVel: shared.uVel, uDye: shared.uDye, uLens: shared.uLens, uRelief: { value: 0 }, uApart: { value: 0 } }, { transparent: true });

// The mesh of the first stage: a uniform grid, the cells the plate covers are flagged.
const meshMaterial = layer(FLAT, /* glsl */ `
uniform float uShow;
void main() {
  vec2 n = vec2(96.0, 48.0);
  vec2 g = vUv * n;
  vec2 w = fwidth(g) * 1.2;
  vec2 edge = 0.5 - abs(fract(g) - 0.5);
  float line = 1.0 - min(smoothstep(0.0, w.x, edge.x), smoothstep(0.0, w.y, edge.y));
  float solid = step(sdBody((floor(g) + 0.5) / n), 0.0);
  vec3 c = mix(vec3(0.02), vec3(0.3), line);
  c = mix(c, vec3(0.86), solid * (1.0 - line * 0.5));
  gl_FragColor = vec4(c, uShow * 0.92);
}`, { uShow: { value: 0 } }, { transparent: true, depthWrite: false });

// One arrow per block of cells: as long as the flow there is fast.
const vectorMaterial = layer(FLAT, /* glsl */ `
uniform sampler2D uVel;
uniform float uShow;
void main() {
  vec2 n = vec2(48.0, 24.0);
  vec2 g = vUv * n;
  vec2 p = fract(g) - 0.5;
  vec2 at = (floor(g) + 0.5) / n;
  vec2 v = texture2D(uVel, at).xy / INFLOW;
  float speed = length(v);
  vec2 dir = speed > 0.0001 ? v / speed : vec2(1.0, 0.0);
  float len = clamp(speed, 0.0, 1.5) * 0.3;
  float px = fwidth(g.x);
  float shaft = length(p - dir * clamp(dot(p, dir), -len, len));
  vec2 q = p - dir * len;
  float along = dot(q, dir);
  float head = max(-along, abs(dot(q, vec2(-dir.y, dir.x))) - 0.085 * (1.0 - along / 0.13));
  float a = max(1.0 - smoothstep(0.022, 0.022 + px * 1.5, shaft), 1.0 - smoothstep(0.0, px * 1.5, head));
  a *= step(0.0, sdBody(at)) * (0.3 + 0.7 * clamp(speed, 0.0, 1.0));
  gl_FragColor = vec4(vec3(0.95), a * uShow);
}`, { uVel: shared.uVel, uShow: { value: 0 } }, { transparent: true, depthWrite: false });

// ---------------------------------------------------------------- the window
// Laid out in pixels of its drawing (128 to one unit of the scene): rail, bar, docks around a
// viewport of two to one.
const PX = 128, WIN_W = 2304, WIN_H = 1152, RAIL = 80, BAR = 64, VIEW_W = 1920, VIEW_H = 960;
const unit = (px) => px / PX;
const VIEW = { w: unit(VIEW_W), h: unit(VIEW_H), x: unit(RAIL + VIEW_W / 2 - WIN_W / 2), y: unit(WIN_H / 2 - BAR - VIEW_H / 2) };
const HUES = ['#22e3f2', '#3ef2a5', '#ff8a1a', '#ff4f8f'];
const LENSES = ['Water', 'Air', 'Fire', 'Stress'];
const ICONS = [
  ['M8 1.5 14 5v6l-6 3.5L2 11V5z', 'M2 5l6 3.5L14 5M8 8.5v6'],
  ['M1.5 3h13v10h-13z', 'M3.5 9.5c1.1-4 2.3-4 3.4 0s2.3 4 3.4 0c.6-2 1.4-2.6 2.2-1.6'],
  ['M1.5 9.2c1.6-3.9 6.8-4.6 13-1.2-5.2 1.9-10.3 2.6-13 1.2z'],
  ['M5.5 4 1.5 8l4 4M10.5 4l4 4-4 4M9 2.5l-2 11'],
  ['M2 2.5h12v3H2zM2 6.5h12v3H2zM2 10.5h12v3H2z', 'M4 4h1.5M4 8h1.5M4 12h1.5'],
];

const chrome = document.createElement('canvas');
chrome.width = WIN_W;
chrome.height = WIN_H;
function drawChrome(active) {
  const c = chrome.getContext('2d');
  const INK = '#f2f2f2', MUTE = '#8f8f94', LINE = '#26262a', DOCK = '#0c0c0e', CONTROL = '#17171a';
  c.fillStyle = DOCK;
  c.fillRect(0, 0, WIN_W, WIN_H);
  c.clearRect(RAIL, BAR, VIEW_W, VIEW_H);
  c.fillStyle = LINE;
  c.fillRect(0, BAR - 2, WIN_W, 2);
  c.fillRect(RAIL - 2, BAR, 2, WIN_H - BAR);
  c.fillRect(RAIL + VIEW_W, BAR, 2, WIN_H - BAR);
  c.fillRect(RAIL, BAR + VIEW_H, VIEW_W, 2);

  c.textBaseline = 'middle';
  c.font = '500 25px Inter, system-ui, sans-serif';
  c.fillStyle = MUTE;
  c.fillText('karman.case', RAIL + 22, BAR / 2);

  // the rail: five workspaces, the first one open
  c.lineWidth = 1.5;
  c.lineJoin = 'round';
  c.lineCap = 'round';
  ICONS.forEach((paths, i) => {
    const y = BAR + 20 + i * 76;
    if (i === 0) {
      c.fillStyle = CONTROL;
      c.beginPath();
      c.roundRect(12, y, 54, 54, 4);
      c.fill();
    }
    c.save();
    c.translate(23, y + 11);
    c.scale(2, 2);
    c.strokeStyle = i === 0 ? INK : MUTE;
    paths.forEach((d) => c.stroke(new Path2D(d)));
    c.restore();
  });

  // the dock: the lens, then what the flow is computed on
  const x = RAIL + VIEW_W + 24, w = WIN_W - x - 24;
  let y = BAR + 26;
  LENSES.forEach((name, i) => {
    if (i === active) {
      c.fillStyle = CONTROL;
      c.beginPath();
      c.roundRect(x - 10, y, w + 20, 54, 4);
      c.fill();
    }
    c.fillStyle = HUES[i];
    c.globalAlpha = i === active ? 1 : 0.45;
    c.beginPath();
    c.arc(x + 12, y + 27, 8, 0, Math.PI * 2);
    c.fill();
    c.globalAlpha = 1;
    c.fillStyle = i === active ? INK : MUTE;
    c.fillText(name, x + 36, y + 28);
    y += 58;
  });
  y += 18;
  c.fillStyle = LINE;
  c.fillRect(x - 24, y, w + 48, 2);
  y += 20;
  const row = (label, value) => {
    c.font = '500 23px Inter, system-ui, sans-serif';
    c.fillStyle = MUTE;
    c.textAlign = 'left';
    c.fillText(label, x, y + 24);
    c.font = "500 21px 'JetBrains Mono', ui-monospace, monospace";
    c.fillStyle = INK;
    c.textAlign = 'right';
    c.fillText(value, x + w, y + 24);
    c.textAlign = 'left';
    y += 48;
  };
  row('Cells', `${NX} × ${NY}`);
  row('Step', '1/60 s');
  row('Plate', `${Math.round(ANGLE * 180 / Math.PI)}°`);

  // the timeline: twenty seconds, as the case
  const top = BAR + VIEW_H + 2;
  c.font = "500 19px 'JetBrains Mono', ui-monospace, monospace";
  c.textAlign = 'center';
  for (let s = 0; s <= 20; s += 1) {
    const tx = RAIL + 40 + s * (VIEW_W - 80) / 20;
    c.fillStyle = LINE;
    c.fillRect(tx - 1, top + (s % 5 === 0 ? 62 : 74), 2, s % 5 === 0 ? 28 : 16);
    if (s % 5 === 0) {
      c.fillStyle = MUTE;
      c.fillText(String(s), tx, top + 36);
    }
  }
  c.textAlign = 'left';
  c.fillStyle = LINE;
  c.fillRect(RAIL + 40, top + 90, VIEW_W - 80, 2);
}

function roundedRect(w, h, r) {
  const s = new THREE.Shape(), x = -w / 2, y = -h / 2;
  s.moveTo(x + r, y);
  s.lineTo(x + w - r, y);
  s.absarc(x + w - r, y + r, r, -Math.PI / 2, 0);
  s.lineTo(x + w, y + h - r);
  s.absarc(x + w - r, y + h - r, r, 0, Math.PI / 2);
  s.lineTo(x + r, y + h);
  s.absarc(x + r, y + h - r, r, Math.PI / 2, Math.PI);
  s.lineTo(x, y + r);
  s.absarc(x + r, y + r, r, Math.PI, Math.PI * 1.5);
  return s;
}

// ---------------------------------------------------------------- the scene
function start() {
  const canvas = one('#scene');
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  if (!renderer.extensions.has('EXT_color_buffer_float') && !renderer.extensions.has('EXT_color_buffer_half_float')) {
    throw new Error('no float targets');
  }
  renderer.setClearColor(0x000000, 1);

  const target = (w, h) => new THREE.WebGLRenderTarget(w, h, {
    type: THREE.HalfFloatType, format: THREE.RGBAFormat, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
    wrapS: THREE.ClampToEdgeWrapping, wrapT: THREE.ClampToEdgeWrapping, depthBuffer: false,
  });
  const pair = (w, h) => {
    const p = { read: target(w, h), write: target(w, h), swap() { [p.read, p.write] = [p.write, p.read]; } };
    return p;
  };
  const vel = pair(NX, NY), pressure = pair(NX, NY), dye = pair(DYE_X, DYE_Y), curl = target(NX, NY), divergence = target(NX, NY);
  const simScene = new THREE.Scene(), simCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), advectVel);
  quad.frustumCulled = false;
  simScene.add(quad);
  const run = (material, to) => {
    quad.material = material;
    renderer.setRenderTarget(to);
    renderer.render(simScene, simCamera);
  };
  run(startVel, vel.read);
  run(startDye, dye.read);
  const push = { at: new THREE.Vector2(), by: new THREE.Vector2() };
  let iterations = 26;
  function step() {
    advectVel.uniforms.uVel.value = vel.read.texture;
    run(advectVel, vel.write);
    vel.swap();
    curlPass.uniforms.uVel.value = vel.read.texture;
    run(curlPass, curl);
    forcePass.uniforms.uVel.value = vel.read.texture;
    forcePass.uniforms.uCurl.value = curl.texture;
    forcePass.uniforms.uAt.value.copy(push.at);
    forcePass.uniforms.uPush.value.copy(push.by);
    push.by.set(0, 0);
    run(forcePass, vel.write);
    vel.swap();
    divergencePass.uniforms.uVel.value = vel.read.texture;
    run(divergencePass, divergence);
    pressurePass.uniforms.uDiv.value = divergence.texture;
    for (let i = 0; i < iterations; i += 1) {
      pressurePass.uniforms.uP.value = pressure.read.texture;
      pressurePass.uniforms.uScale.value = i === 0 ? 0.8 : 1;
      run(pressurePass, pressure.write);
      pressure.swap();
    }
    projectPass.uniforms.uP.value = pressure.read.texture;
    projectPass.uniforms.uVel.value = vel.read.texture;
    run(projectPass, vel.write);
    vel.swap();
    advectDye.uniforms.uVel.value = vel.read.texture;
    advectDye.uniforms.uDye.value = dye.read.texture;
    run(advectDye, dye.write);
    dye.swap();
    shared.uVel.value = vel.read.texture;
    shared.uDye.value = dye.read.texture;
    renderer.setRenderTarget(null);
  }

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(28, 1, 0.1, 400);

  // Light to mirror: a dark room with three lit panels.
  const room = new THREE.Scene();
  const panel = (w, h, x, y, z, glow) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(glow, glow, glow), side: THREE.DoubleSide }));
    m.position.set(x, y, z);
    m.lookAt(0, 0, 0);
    room.add(m);
  };
  panel(30, 12, 0, 22, 8, 5);
  panel(8, 26, -26, 4, 10, 2.2);
  panel(8, 26, 26, 2, 4, 1.1);
  panel(40, 20, 0, -4, 34, 0.5);
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(room, 0.04).texture;
  pmrem.dispose();

  const win = new THREE.Group();
  win.rotation.order = 'YXZ';
  scene.add(win);

  const W = unit(WIN_W), H = unit(WIN_H);
  const caseGeometry = new THREE.ExtrudeGeometry(roundedRect(W + 0.44, H + 0.44, 0.3), { depth: 0.5, bevelEnabled: true, bevelSize: 0.07, bevelThickness: 0.07, bevelSegments: 4, curveSegments: 16 });
  const body = new THREE.Mesh(caseGeometry, new THREE.MeshStandardMaterial({ color: 0x101013, metalness: 0.85, roughness: 0.36 }));
  body.position.z = -0.59;
  win.add(body);

  const field = new THREE.Mesh(new THREE.PlaneGeometry(VIEW.w, VIEW.h, 256, 128), fieldMaterial);
  const grid = new THREE.Mesh(new THREE.PlaneGeometry(VIEW.w, VIEW.h), meshMaterial);
  const vectors = new THREE.Mesh(new THREE.PlaneGeometry(VIEW.w, VIEW.h), vectorMaterial);
  [grid, field, vectors].forEach((m, i) => {
    m.position.set(VIEW.x, VIEW.y, 0.002 + i * 0.002);
    m.renderOrder = i + 1;
    win.add(m);
  });

  drawChrome(0);
  const chromeTexture = new THREE.CanvasTexture(chrome);
  chromeTexture.colorSpace = THREE.SRGBColorSpace;
  chromeTexture.anisotropy = renderer.capabilities.getMaxAnisotropy();
  const chromeMaterial = new THREE.MeshBasicMaterial({ map: chromeTexture, transparent: true, depthWrite: false, toneMapped: false });
  const face = new THREE.Mesh(new THREE.PlaneGeometry(W, H), chromeMaterial);
  face.position.z = 0.01;
  face.renderOrder = 5;
  win.add(face);
  if (document.fonts && document.fonts.ready) {
    document.fonts.load('500 25px Inter').then(() => document.fonts.ready).then(() => {
      drawChrome(lensNow);
      chromeTexture.needsUpdate = true;
    }).catch(() => {});
  }

  // the playhead of the timeline
  const head = new THREE.Mesh(new THREE.PlaneGeometry(0.03, 0.62), new THREE.MeshBasicMaterial({ color: 0xf2f2f2, transparent: true, toneMapped: false }));
  head.position.set(0, unit(WIN_H / 2 - BAR - VIEW_H - 66), 0.012);
  head.renderOrder = 6;
  win.add(head);

  // the plate: a body standing in the flow
  const plateShape = new THREE.Shape();
  const half = HALF * VIEW.h, rad = RADIUS * VIEW.h;
  plateShape.absarc(0, half, rad, 0, Math.PI);
  plateShape.absarc(0, -half, rad, Math.PI, Math.PI * 2);
  const plate = new THREE.Mesh(
    new THREE.ExtrudeGeometry(plateShape, { depth: 1, bevelEnabled: false, curveSegments: 12 }),
    new THREE.MeshStandardMaterial({ color: 0xe6e6ea, metalness: 1, roughness: 0.24 }),
  );
  plate.rotation.z = ANGLE;
  plate.renderOrder = 4;
  win.add(plate);

  // the ground under it: a grid, lit by the lens
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(400, 400), new THREE.ShaderMaterial({
    uniforms: { uGlow: { value: new THREE.Color(HUES[0]) }, uAt: { value: new THREE.Vector2() } },
    vertexShader: /* glsl */ `
varying vec3 vWorld;
void main() {
  vec4 w = modelMatrix * vec4(position, 1.0);
  vWorld = w.xyz;
  gl_Position = projectionMatrix * viewMatrix * w;
}`,
    fragmentShader: /* glsl */ `
precision highp float;
varying vec3 vWorld;
uniform vec3 uGlow;
uniform vec2 uAt;
void main() {
  vec2 g = vWorld.xz / 2.5;
  vec2 a = abs(fract(g - 0.5) - 0.5) / (fwidth(g) * 1.2);
  float line = 1.0 - min(min(a.x, a.y), 1.0);
  float d = length(vWorld.xz - uAt);
  vec3 c = vec3(0.17) * line * exp(-d * 0.055);
  c += uGlow * 0.2 * exp(-d * d * 0.006);
  gl_FragColor = vec4(c, 1.0);
}`,
  }));
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -6.4;
  scene.add(floor);

  // the names of the layers, set in the page and held at their corners
  const tags = ['mesh', 'field', 'vectors'].map((name, i) => {
    const anchor = new THREE.Object3D();
    [grid, field, vectors][i].add(anchor);
    anchor.position.set(-VIEW.w / 2 + (2 - i) * VIEW.w * 0.3, VIEW.h / 2, 0);
    return { node: one(`[data-tag="${name}"]`), anchor };
  });

  // ---- what the scroll position sets: one row per beat
  // fit: how many units the window is wide; fx, fy: where the object sits, as a share of the view;
  // ox, oy: a shift in units; rx, ry: its turn; apart: the layers; relief: speed as a surface.
  const WIDE = [
    { fit: 41, fx: 0.23, fy: -0.02, ox: 0, oy: 0, rx: 0.06, ry: -0.5, apart: 0, relief: 0 },
    { fit: 18.9, fx: 0, fy: 0.08, ox: 0, oy: 0, rx: 0, ry: 0, apart: 0, relief: 0 },
    { fit: 30, fx: 0.04, fy: 0.03, ox: 0, oy: 0, rx: 0.2, ry: -0.62, apart: 1, relief: 0 },
    { fit: 25, fx: 0.03, fy: 0.02, ox: 0, oy: 0, rx: -0.98, ry: -0.42, apart: 0, relief: 1 },
  ];
  const NARROW = [
    { fit: 21.5, fx: 0, fy: -0.21, ox: 0, oy: 0, rx: 0.04, ry: -0.3, apart: 0, relief: 0 },
    { fit: 15.6, fx: 0, fy: -0.05, ox: -VIEW.x, oy: -VIEW.y, rx: 0, ry: 0, apart: 0, relief: 0 },
    { fit: 23.5, fx: 0.03, fy: -0.05, ox: 0, oy: 0, rx: 0.2, ry: -0.6, apart: 1, relief: 0 },
    { fit: 19.5, fx: 0, fy: -0.07, ox: 0, oy: 0, rx: -0.95, ry: -0.3, apart: 0, relief: 1 },
  ];
  const ease = (t) => t * t * (3 - 2 * t);
  const state = {};
  function pose(p) {
    const narrow = camera.aspect < 1.2 || window.innerWidth < 1240;
    const rows = narrow ? NARROW : WIDE;
    const i = Math.min(rows.length - 2, Math.floor(p)), t = ease(Math.min(1, Math.max(0, p - i)));
    for (const key of Object.keys(rows[0])) state[key] = rows[i][key] + (rows[i + 1][key] - rows[i][key]) * t;
    // stacked under the headline, the window takes a share of the height, not of the width
    if (narrow) state.fit *= 1 + (Math.max(1, camera.aspect / 0.95) - 1) * (1 - Math.min(1, p));
    return state;
  }

  // ---- the pointer: it pushes the flow, and pressed it carries the plate
  const ray = new THREE.Raycaster(), pointer = new THREE.Vector2();
  const aim = new THREE.Vector2(0.24, 0.5), at = new THREE.Vector2(0.24, 0.5), last = new THREE.Vector2();
  let held = false, lastHit = null, tiltX = 0, tiltY = 0, tap = null;
  const pressable = (node) => node instanceof Element && node.closest('a, button, .cmd, main, footer');
  function hit(event) {
    const r = canvas.getBoundingClientRect();
    pointer.set(((event.clientX - r.left) / r.width) * 2 - 1, -((event.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(pointer, camera);
    const found = ray.intersectObject(field, false)[0];
    return found ? found.uv : null;
  }
  const place = (uv) => aim.set(Math.min(0.9, Math.max(0.1, uv.x)), Math.min(0.86, Math.max(0.14, uv.y)));
  window.addEventListener('pointerdown', (event) => {
    if (pressable(event.target) || !visible) return;
    const uv = hit(event);
    if (!uv) return;
    // a finger also scrolls the page: it moves the plate only when it comes up where it went down
    if (event.pointerType === 'touch') {
      tap = { uv: uv.clone(), x: event.clientX, y: event.clientY };
      return;
    }
    held = true;
    place(uv);
    if (event.pointerType === 'mouse') event.preventDefault();
  });
  window.addEventListener('pointermove', (event) => {
    tiltX = (event.clientX / window.innerWidth) * 2 - 1;
    tiltY = (event.clientY / window.innerHeight) * 2 - 1;
    if (!visible) return;
    const uv = pressable(event.target) ? null : hit(event);
    document.body.style.cursor = uv ? (held ? 'grabbing' : 'grab') : '';
    if (uv && held) place(uv);
    if (uv && lastHit && !held) {
      push.at.copy(uv);
      push.by.set((uv.x - lastHit.x) * NX, (uv.y - lastHit.y) * NY).multiplyScalar(5).clampLength(0, 160);
    }
    lastHit = uv ? uv.clone() : null;
  });
  window.addEventListener('pointerup', (event) => {
    if (tap && Math.hypot(event.clientX - tap.x, event.clientY - tap.y) < 12) place(tap.uv);
    tap = null;
    held = false;
  });
  window.addEventListener('pointercancel', () => {
    tap = null;
    held = false;
  });

  // ---- lenses and the run button
  const lensButtons = all('.lens'), runButton = one('.run');
  let lensNow = 0, running = !still.matches;
  const lensAim = [1, 0, 0, 0], glow = new THREE.Color(HUES[0]), glowAim = new THREE.Color(HUES[0]);
  lensButtons.forEach((button, i) => button.addEventListener('click', () => {
    lensNow = i;
    lensButtons.forEach((b, j) => {
      b.classList.toggle('on', j === i);
      b.setAttribute('aria-pressed', String(j === i));
    });
    lensAim.forEach((_, j) => { lensAim[j] = j === i ? 1 : 0; });
    glowAim.set(HUES[i]);
    drawChrome(i);
    chromeTexture.needsUpdate = true;
  }));
  const showRun = () => {
    runButton.classList.toggle('paused', !running);
    runButton.setAttribute('aria-label', running ? 'Pause the flow' : 'Run the flow');
  };
  runButton.addEventListener('click', () => {
    running = !running;
    showRun();
  });
  showRun();

  // ---- size
  // Three levels of quality; a device that cannot keep up is moved down one (see the frame).
  const LEVELS = [{ ratio: 2, sweeps: 26 }, { ratio: 1.25, sweeps: 22 }, { ratio: 1, sweeps: 14 }];
  let level = 0;
  function resize() {
    const w = window.innerWidth, h = window.innerHeight;
    iterations = LEVELS[level].sweeps;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, LEVELS[level].ratio));
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    // the second beat: the whole window, nine units high, in the view above the headline; on an
    // upright screen the viewport alone, as wide as the screen
    const whole = { fit: Math.max(18.9, 11.8 * camera.aspect), fx: 0, fy: 0.08, ox: 0, oy: 0 };
    Object.assign(WIDE[1], whole);
    Object.assign(NARROW[1], camera.aspect > 1 ? whole : { fit: 15.6, fx: 0, fy: -0.05, ox: -VIEW.x, oy: -VIEW.y });
  }
  window.addEventListener('resize', resize);
  resize();

  // ---- a frame
  const beats = one('.beats');
  const corner = new THREE.Vector3();
  let visible = true, shown = 0, before = performance.now(), owed = 0, warm = 420, clock = 0, seen = 0, slow = 0;
  const tan = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  function frame(now) {
    const took = (now - before) / 1000;
    const dt = Math.max(0, Math.min(0.05, took));
    before = now;
    const vh = window.innerHeight;
    visible = window.scrollY < beats.offsetHeight && !document.hidden;
    if (!visible) return;

    // the flow: a fixed step, at most two a frame; at the start it runs ahead so a wake is there
    last.copy(at);
    at.lerp(aim, Math.min(1, dt * 9));
    shared.uBody.value.copy(at);
    shared.uBodyVel.value.set((at.x - last.x) * NX, (at.y - last.y) * NY).divideScalar(Math.max(dt, 0.008)).clampLength(0, 260);
    let steps = 0;
    if (warm > 0) {
      // before the first picture the flow runs ahead unseen, so a wake is there when it shows
      steps = Math.min(warm, 28);
      warm -= steps;
      for (let i = 0; i < steps; i += 1) step();
      if (warm > 0) return;
      steps = 0;
      page.classList.add('ready');
    } else if (running || held) {
      owed = Math.min(owed + dt, STEP * 2);
      while (owed >= STEP) {
        owed -= STEP;
        steps += 1;
      }
      clock += dt;
    }
    for (let i = 0; i < steps; i += 1) step();

    // ninety frames are counted; if most of them took longer than a fortieth of a second, the
    // scene is drawn with fewer pixels and the pressure with fewer sweeps
    if (level < LEVELS.length - 1 && took < 0.25) {
      seen += 1;
      if (took > 1 / 40) slow += 1;
      if (seen === 90) {
        if (slow > 60) {
          level += 1;
          resize();
        }
        seen = 0;
        slow = 0;
      }
    }

    // where the scroll position has the scene
    const goal = Math.min(3, Math.max(0, window.scrollY / vh));
    shown = still.matches ? goal : shown + (goal - shown) * Math.min(1, dt * 7);
    const s = pose(shown);
    const distance = s.fit / (2 * tan * camera.aspect), viewH = 2 * distance * tan, viewW = viewH * camera.aspect;
    camera.position.set(0, 0.9, distance);
    camera.lookAt(0, 0, 0);
    const sway = still.matches ? 0 : 1 - s.relief * 0.5;
    win.position.set(s.fx * viewW + s.ox, s.fy * viewH + s.oy, 0);
    win.rotation.set(s.rx + tiltY * 0.025 * sway, s.ry + tiltX * 0.05 * sway, 0);

    // the layers come out of the window; the plate stays with the field
    grid.position.z = 0.002;
    field.position.z = 0.004 + s.apart * 2.4;
    vectors.position.z = 0.006 + s.apart * 4.8;
    meshMaterial.uniforms.uShow.value = s.apart;
    vectorMaterial.uniforms.uShow.value = s.apart;
    fieldMaterial.uniforms.uRelief.value = s.relief;
    fieldMaterial.uniforms.uApart.value = s.apart;
    chromeMaterial.opacity = 1 - s.apart * 0.25;
    plate.position.set(VIEW.x + (at.x - 0.5) * VIEW.w, VIEW.y + (at.y - 0.5) * VIEW.h, field.position.z);
    plate.scale.z = 0.16 + s.relief * 1.5;
    head.position.x = unit(RAIL + 40 + ((clock % 20) / 20) * (VIEW_W - 80) - WIN_W / 2);

    for (let i = 0; i < 4; i += 1) {
      const c = shared.uLens.value.getComponent(i);
      shared.uLens.value.setComponent(i, c + (lensAim[i] - c) * Math.min(1, dt * 6));
    }
    glow.lerp(glowAim, Math.min(1, dt * 6));
    floor.material.uniforms.uGlow.value.copy(glow);
    floor.material.uniforms.uAt.value.set(win.position.x, 0);
    floor.position.y = win.position.y - 6.4;

    renderer.setRenderTarget(null);
    renderer.render(scene, camera);

    const w = window.innerWidth;
    for (const tag of tags) {
      corner.setFromMatrixPosition(tag.anchor.matrixWorld).project(camera);
      tag.node.style.opacity = s.apart.toFixed(3);
      tag.node.style.transform = `translate(${((corner.x * 0.5 + 0.5) * w).toFixed(1)}px, ${((-corner.y * 0.5 + 0.5) * vh - 34).toFixed(1)}px)`;
    }
  }
  const tick = (now) => {
    requestAnimationFrame(tick);
    frame(now);
  };
  requestAnimationFrame(tick);
}

try {
  start();
} catch (error) {
  // No WebGL 2, or no targets to compute into: the picture stands in, the page stays whole.
  page.classList.add('flat');
  console.warn('Nabla: the scene cannot be drawn here.', error);
}
