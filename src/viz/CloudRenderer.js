import * as THREE from 'three'
import { GPUComputationRenderer } from 'three/examples/jsm/misc/GPUComputationRenderer.js'
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js'
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js'
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js'
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js'
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js'

/*
 * Renders the particle cloud with THREE.Points and animates everything that
 * changes, so a viewer can follow each point:
 *
 *  - Layout morphs: every point travels from where it is to its place in the
 *    next layout, on the GPU, with a per-point stagger (aDelay) so the change
 *    flows across the data instead of jumping.
 *  - Colour, filter and highlight changes crossfade instead of snapping;
 *    filtered-out points shrink to faint ghosts.
 *  - Cursor physics: offsets and velocities live in a float texture stepped by
 *    a GPGPU pass as a damped spring; the vertex shader adds the offset.
 *  - The camera eases to its target; a 2D overlay draws axes and labels.
 *
 * Every animation collapses to an instant change when reduced motion is on.
 */

const DYN_SHADER = /* glsl */ `
  uniform sampler2D tBase;
  uniform vec2  uMouse;
  uniform float uRadius;
  uniform float uStrength;
  uniform float uDt;
  uniform float uStiffness;
  uniform float uDamping;

  void main() {
    vec2 uv = gl_FragCoord.xy / resolution.xy;
    vec4 s = texture2D(textureDyn, uv);
    vec2 off = s.xy;
    vec2 vel = s.zw;
    vec2 base = texture2D(tBase, uv).xy;
    vec2 d = base + off - uMouse;
    float dist = length(d);
    vec2 acc = -uStiffness * off - uDamping * vel;
    if (uStrength > 0.0 && dist < uRadius && dist > 1e-7) {
      float f = 1.0 - dist / uRadius;
      acc += (d / dist) * f * f * uStrength;
    }
    vel += acc * uDt;
    off += vel * uDt;
    float m = length(off);
    float lim = uRadius * 1.5;
    if (m > lim) off *= lim / m;
    gl_FragColor = vec4(off, vel);
  }
`

const POINT_VERT = /* glsl */ `
  attribute vec2  aTarget;
  attribute float aDelay;
  attribute vec2  aRef;
  attribute vec3  aColor;
  attribute vec3  aColorPrev;
  attribute float aVis;
  attribute float aVisPrev;
  attribute float aCat;
  attribute float aIdx;
  attribute float aOrder;
  attribute float aBend;
  attribute float aSel;
  attribute float aHeight;    // value 0..1, used as height in 3D

  uniform sampler2D tDyn;
  uniform float uUseDyn;
  uniform float uSize;
  uniform float uRadius;
  uniform float uMorph;
  uniform float uStagger;
  uniform float uIntro;
  uniform float uColorT;
  uniform float uVisT;
  uniform float uHover;
  uniform float uFocusCat;
  uniform float uFocusAmt;
  uniform float uFocusDim;
  uniform float uPulse;
  uniform float uReplay;
  uniform float uMorphStep;   // how far uMorph moves during one shutter interval
  uniform float uTrailSec;    // shutter time for motion trails (0 = off)
  uniform float uWpp;         // world units per CSS pixel
  uniform float uDpr;
  uniform float uSpread;      // >1 when zoomed out on dense data: dots soften into a density glow
  uniform float uLinear;      // 1 in the glow pipeline (colours are blended in linear light)
  uniform float uPin;         // index of the pinned point (-1 = none)
  uniform float uSelAmt;      // 0..1 strength of the lasso selection highlight
  uniform float uSelPulse;
  uniform float uLens;        // 0..1 magnifier strength
  uniform vec2  uLensC;
  uniform float uLensR;
  uniform float uLensK;
  uniform float uLift;        // 0 = flat, 1 = fully lifted into 3D
  uniform float uHeight;      // world height of the tallest point
  uniform float uCamDist;
  uniform float uDepthRange;

  varying float vSoft;
  varying vec3  vColor;
  varying float vAlpha;
  varying float vHover;
  varying vec2  vDir;         // screen-space direction of travel (y down)
  varying float vTrail;       // trail length in device pixels
  varying float vSize;        // dot diameter in device pixels

  // Ease with slight anticipation and overshoot, so arrivals settle like a spring.
  float easeMorph(float t) {
    const float c2 = 0.9 * 1.525;
    return t < 0.5
      ? (pow(2.0 * t, 2.0) * ((c2 + 1.0) * 2.0 * t - c2)) / 2.0
      : (pow(2.0 * t - 2.0, 2.0) * ((c2 + 1.0) * (t * 2.0 - 2.0) + c2) + 2.0) / 2.0;
  }
  float localT(float m) {
    return clamp((m - aDelay * uStagger) / (1.0 - uStagger), 0.0, 1.0);
  }
  // Every point travels on a gentle arc. Bend is always positive, so all paths
  // swirl the same way and crossing streams pass on opposite sides.
  vec2 pathAt(float e) {
    vec2 a = position.xy;
    vec2 d = aTarget - a;
    vec2 perp = vec2(-d.y, d.x);
    return a + d * e + perp * aBend * 4.0 * e * (1.0 - e);
  }

  void main() {
    float lt = localT(uMorph);
    float e = easeMorph(lt);
    vec2 p = pathAt(e);
    vec2 vel = (p - pathAt(easeMorph(localT(uMorph - uMorphStep)))) / max(uTrailSec, 1e-4);
    vec2 off = vec2(0.0);
    if (uUseDyn > 0.5) {
      vec4 dyn = texture2D(tDyn, aRef);
      off = dyn.xy;
      vel += dyn.zw;
    }
    p += off;

    float vis = mix(aVisPrev, aVis, smoothstep(0.0, 1.0, uVisT));
    float intro = uIntro > 0.5 ? clamp(e, 0.0, 1.0) : 1.0;
    // During the assembly, points start as a faint haze and condense as they arrive.
    float alpha = mix(0.07, 1.0, vis) * mix(0.14, 1.0, intro);
    float size = uSize * mix(0.55, 1.0, vis) * mix(0.5, 1.0, intro);
    vec3 col = mix(aColorPrev, aColor, uColorT);

    // Lasso selection: chosen points pop, everything else steps back.
    if (uSelAmt > 0.001) {
      if (aSel > 0.5) {
        size *= 1.0 + 0.35 * uSelAmt + uSelPulse;
        col = mix(col, vec3(1.0), 0.1 * uSelAmt);
      } else {
        alpha *= mix(1.0, 0.16, uSelAmt);
      }
    }

    if (uFocusAmt > 0.001) {
      if (abs(aCat - uFocusCat) < 0.5) {
        size *= 1.0 + 0.3 * uFocusAmt + uPulse;
        col = mix(col, vec3(1.0), 0.12 * uFocusAmt);
      } else {
        alpha *= mix(1.0, uFocusDim, uFocusAmt);
      }
    }

    // Replay: a point appears when playback reaches it, as a brief bright spark.
    if (uReplay >= 0.0) {
      float rv = clamp((uReplay - aOrder) / 0.025, 0.0, 1.0);
      if (uReplay < aOrder) alpha = 0.0;
      size *= mix(2.6, 1.0, rv);
      col = mix(vec3(1.0), col, rv);
    }

    float energy = clamp(length(off) / max(uRadius, 1e-6), 0.0, 1.0);
    col = mix(col, vec3(1.0), energy * 0.45);
    size *= 1.0 + energy * 0.6;

    vHover = abs(aIdx - uHover) < 0.5 || abs(aIdx - uPin) < 0.5 ? 1.0 : 0.0;
    if (vHover > 0.5) {
      size *= 2.6;
      alpha = 1.0;
    }
    if (alpha < 0.004 || size < 0.05) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      gl_PointSize = 0.0;
      return;
    }
    // Magnifier: a fisheye around the cursor spreads and enlarges the points under it.
    if (uLens > 0.001) {
      vec2 d = p - uLensC;
      float r = length(d) / uLensR;
      if (r < 1.0 && r > 1e-6) {
        float f = (uLensK + 1.0) * r / (uLensK * r + 1.0);
        p = uLensC + d * mix(1.0, f / r, uLens);
        size *= 1.0 + uLens * 1.3 * (1.0 - r);
      }
    }

    // Overview: soften and widen each dot when zoomed out on dense data.
    vSoft = clamp((uSpread - 1.0) / 1.6, 0.0, 1.0);
    if (vHover < 0.5) {
      size *= uSpread;
      alpha /= 1.0 + 1.4 * vSoft;
    }
    if (uLinear > 0.5) col = pow(col, vec3(2.2));

    // Motion trail: distance travelled during the shutter time, in device pixels.
    float speed = length(vel);
    float trail = uTrailSec > 0.0 && vHover < 0.5 ? speed * uTrailSec / max(uWpp, 1e-9) * uDpr : 0.0;
    trail = min(trail, 46.0 * uDpr);
    // 3D lift: taller points finish rising a little later, so the cloud grows.
    float rise = clamp((uLift - aHeight * 0.3) / 0.7, 0.0, 1.0);
    rise = rise * rise * (3.0 - 2.0 * rise);
    vec4 mv = modelViewMatrix * vec4(p, aHeight * uHeight * rise, 1.0);
    if (uLift > 0.001) {
      // Depth cue: nearer points slightly larger and brighter, farther ones recede.
      float rel = clamp((-mv.z - uCamDist) / max(uDepthRange, 1e-6), -1.0, 1.0);
      size *= 1.0 - 0.3 * rel * uLift;
      vAlpha = alpha * (1.0 - 0.4 * max(rel, 0.0) * uLift);
      trail *= 1.0 - uLift;
    }
    gl_Position = projectionMatrix * mv;
    gl_PointSize = size + 2.0 * trail + 2.0;
    vColor = col;
    if (uLift <= 0.001) vAlpha = alpha;
    vDir = speed > 1e-9 ? normalize(vec2(vel.x, -vel.y)) : vec2(1.0, 0.0);
    vTrail = trail;
    vSize = size;
  }
`

const POINT_FRAG = /* glsl */ `
  uniform float uOpacity;
  varying vec3  vColor;
  varying float vAlpha;
  varying float vHover;

  varying vec2  vDir;
  varying float vTrail;
  varying float vSize;
  varying float vSoft;

  void main() {
    // Sprite-local position in device pixels (y down), centred on the point.
    float S = vSize + 2.0 * vTrail + 2.0;
    vec2 q = (gl_PointCoord - 0.5) * S;
    float R = vSize * 0.5;

    if (vHover > 0.5) {
      float d = length(q);
      if (d > R) discard;
      float ring = smoothstep(R * 0.62, R * 0.7, d);
      gl_FragColor = vec4(mix(vColor, vec3(0.97), ring), 1.0);
      return;
    }

    // Distance to a tapered capsule running from the head back along -vDir.
    float h = vTrail > 0.5 ? clamp(dot(q, -vDir) / vTrail, 0.0, 1.0) : 0.0;
    float rad = max(0.5, R * mix(1.0, 0.35, h));
    float d = length(q + vDir * vTrail * h);
    if (d > rad + 1.0) discard;
    // Crisp edge with a one-pixel anti-aliased rim; the tail fades out behind.
    // In overview the profile blends toward a soft gaussian.
    float edge = 1.0 - smoothstep(rad - 1.0, rad + 1.0, d);
    edge = mix(edge, exp(-3.2 * (d * d) / max(rad * rad, 1e-4)), vSoft);
    float a = edge * pow(1.0 - h, 1.6) * vAlpha * uOpacity;
    if (a < 0.003) discard;
    gl_FragColor = vec4(vColor, a);
  }
`

// Hue-preserving tone map with a soft knee: below the knee a pixel keeps exactly
// the colour of its points; above it, extra overlap compresses smoothly toward
// full brightness without changing hue. Very dense cores warm slightly to white.
const TONEMAP_SHADER = {
  uniforms: { tDiffuse: { value: null }, uKnee: { value: 0.55 } },
  vertexShader: `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: `
    uniform sampler2D tDiffuse;
    uniform float uKnee;
    varying vec2 vUv;
    void main() {
      vec3 c = texture2D(tDiffuse, vUv).rgb;
      float lum = max(max(c.r, c.g), c.b);
      if (lum < 1e-5) { gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0); return; }
      float k = uKnee;
      float m = lum < k ? lum : k + (1.0 - k) * (1.0 - exp(-(lum - k) / (1.0 - k)));
      vec3 col = c * (m / lum);
      col = mix(col, vec3(m), smoothstep(1.3, 5.0, lum) * 0.3);
      gl_FragColor = vec4(col, 1.0);
    }`,
}

// Adds the chamber background (a soft vignette) under the lit points.
const BACKGROUND_SHADER = {
  uniforms: {
    tDiffuse: { value: null },
    uCenter: { value: new THREE.Color('#141a25') },
    uEdge: { value: new THREE.Color('#0f131b') },
    uAspect: { value: 1 },
    uVignette: { value: 1 },
  },
  vertexShader: `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: `
    uniform sampler2D tDiffuse;
    uniform vec3 uCenter;
    uniform vec3 uEdge;
    uniform float uAspect;
    uniform float uVignette;
    varying vec2 vUv;
    void main() {
      vec2 q = (vUv - vec2(0.55, 0.55)) * vec2(uAspect, 1.0);
      float t = smoothstep(0.0, 0.9, length(q) / 1.1) * uVignette + (1.0 - uVignette);
      vec3 bg = mix(uCenter, uEdge, t);
      gl_FragColor = vec4(bg + texture2D(tDiffuse, vUv).rgb, 1.0);
    }`,
}

const REPEL_RADIUS_PX = 80
const PICK_RADIUS_PX = 10
const MORPH_MS = 1150
const MORPH_STAGGER = 0.4
const INTRO_MS = 1900
const INTRO_STAGGER = 0.55
const COLOR_MS = 450
const VIS_MS = 380

const C2 = 0.9 * 1.525
/** Mirrors easeMorph in the vertex shader: slight anticipation and overshoot. */
const easeMorph = (t) =>
  t < 0.5
    ? (Math.pow(2 * t, 2) * ((C2 + 1) * 2 * t - C2)) / 2
    : (Math.pow(2 * t - 2, 2) * ((C2 + 1) * (t * 2 - 2) + C2) + 2) / 2
const TRAIL_SEC = 0.045

/**
 * Smooth zoom-and-pan path (van Wijk & Nuij, 2003): far jumps zoom out, travel,
 * then zoom in, so the viewer keeps their bearings. p = [cx, cy, width].
 */
function zoomPath(p0, p1, rho = 1.35) {
  const [ux0, uy0, w0] = p0
  const [ux1, uy1, w1] = p1
  const dx = ux1 - ux0
  const dy = uy1 - uy0
  const d2 = dx * dx + dy * dy
  const rho2 = rho * rho
  let S
  let at
  if (d2 < 1e-18) {
    S = Math.log(w1 / w0) / rho
    at = (t) => [ux0 + t * dx, uy0 + t * dy, w0 * Math.exp(rho * t * S)]
  } else {
    const d1 = Math.sqrt(d2)
    const b0 = (w1 * w1 - w0 * w0 + rho2 * rho2 * d2) / (2 * w0 * rho2 * d1)
    const b1 = (w1 * w1 - w0 * w0 - rho2 * rho2 * d2) / (2 * w1 * rho2 * d1)
    const r0 = Math.log(Math.sqrt(b0 * b0 + 1) - b0)
    const r1 = Math.log(Math.sqrt(b1 * b1 + 1) - b1)
    S = (r1 - r0) / rho
    at = (t) => {
      const s = t * S
      const c0 = Math.cosh(r0)
      const u = (w0 / (rho2 * d1)) * (c0 * Math.tanh(rho * s + r0) - Math.sinh(r0))
      return [ux0 + u * dx, uy0 + u * dy, (w0 * c0) / Math.cosh(rho * s + r0)]
    }
  }
  const ms = Math.min(1700, Math.max(550, Math.abs(S) * 520))
  return { at, ms: Number.isFinite(ms) ? ms : 700 }
}
const smooth = (t) => t * t * (3 - 2 * t)

export class CloudRenderer {
  constructor(container, { onHover, onMorphEnd, onPin, onSelect, quality = 'auto', vignette = true } = {}) {
    this.container = container
    this.onHover = onHover || (() => {})
    this.onMorphEnd = onMorphEnd || (() => {})
    this.onPin = onPin || (() => {})
    this.onSelect = onSelect || (() => {})
    this.tool = 'pan'
    this.lens = { amt: 0, on: false, locked: false }
    this.pinned = null // { i, neighbors, at }
    this.lasso = null // { pts: [[x, y], ...] }
    this.sel = { amt: 0, target: 0, at: 0, has: false }
    this.pinCard = null
    // 3D lift: amount animates between 0 and 1; orbit angles apply in proportion.
    this.lift = { amt: 0, from: 0, to: 0, start: 0 }
    this.orbit = { tilt: 0.95, yaw: -0.55, vt: 0, vy: 0 }
    this.pv = new THREE.Matrix4()
    this.pendingPick = null
    this.repel = true
    this.reduced = false
    this.points = null
    this.hover = -1
    this.mouse = { inside: false, px: 0, py: 0, lastPx: 0, lastPy: 0, speed: 0 }
    this.view = { cx: 0, cy: 0, half: 1 }
    this.viewTarget = { cx: 0, cy: 0, half: 1 }
    this.insets = { top: 0, right: 0, bottom: 0, left: 0 }
    this.bounds = { minX: -1, maxX: 1, minY: -1, maxY: 1 }
    this.basePointSize = 3
    this.pointScale = 1
    this.anim = { morph: 1, morphDur: MORPH_MS, stagger: MORPH_STAGGER, color: 1, vis: 1, focus: 0, focusTarget: 0, focusAt: 0 }
    this.overlay = null
    this.prevOverlay = null
    this.replay = { order: null, p: -1, playing: false, duration: 9000, onProgress: null }
    // Rendering quality: 'high' = glow + bloom, 'low' = flat alpha blending.
    // 'auto' starts high and steps down if frames run slow on this device.
    this.quality = quality
    this.glowWanted = true
    this.bloomOn = quality !== 'low'
    this.vignette = vignette
    this.frameTimes = []

    const renderer = new THREE.WebGLRenderer({ antialias: false, alpha: true, powerPreference: 'high-performance' })
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    renderer.setClearColor(0x000000, 0)
    container.appendChild(renderer.domElement)
    Object.assign(renderer.domElement.style, { display: 'block', touchAction: 'none', position: 'absolute', inset: '0' })
    this.renderer = renderer

    const overlay = document.createElement('canvas')
    Object.assign(overlay.style, { position: 'absolute', inset: '0', pointerEvents: 'none' })
    container.appendChild(overlay)
    this.overlayCanvas = overlay
    this.ctx = overlay.getContext('2d')

    this.scene = new THREE.Scene()
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, -10, 10)
    this.camera.position.z = 5

    this.material = new THREE.ShaderMaterial({
      vertexShader: POINT_VERT,
      fragmentShader: POINT_FRAG,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      uniforms: {
        tDyn: { value: null },
        uUseDyn: { value: 0 },
        uSize: { value: 3 },
        uRadius: { value: 0.1 },
        uMorph: { value: 1 },
        uStagger: { value: MORPH_STAGGER },
        uIntro: { value: 0 },
        uColorT: { value: 1 },
        uVisT: { value: 1 },
        uHover: { value: -1 },
        uFocusCat: { value: -9 },
        uFocusAmt: { value: 0 },
        uFocusDim: { value: 0.25 },
        uPulse: { value: 0 },
        uReplay: { value: -1 },
        uMorphStep: { value: 0 },
        uTrailSec: { value: TRAIL_SEC },
        uWpp: { value: 0.01 },
        uDpr: { value: 1 },
        uSpread: { value: 1 },
        uPin: { value: -1 },
        uSelAmt: { value: 0 },
        uSelPulse: { value: 0 },
        uLens: { value: 0 },
        uLensC: { value: new THREE.Vector2() },
        uLensR: { value: 0.1 },
        uLensK: { value: 3.2 },
        uLift: { value: 0 },
        uHeight: { value: 1 },
        uCamDist: { value: 50 },
        uDepthRange: { value: 2 },
        uLinear: { value: 0 },
        uOpacity: { value: 0.88 },
      },
    })

    this._buildComposer()
    this._applyPipeline()
    this._bind()
    this.resize()
    this._ro = new ResizeObserver(() => this.resize())
    this._ro.observe(container)
    this.timer = new THREE.Timer()
    this.timer.connect(document)
    this._raf = requestAnimationFrame(this._tick)
  }

  // ───────────── data ─────────────

  /** Loads a dataset. With intro, points condense from a haze into the layout. */
  setData(points, colors, layout, { intro = true } = {}) {
    this._disposeCloud()
    this.points = points
    const n = points.count
    this._setHover(-1)
    if (!n) return

    const side = Math.ceil(Math.sqrt(n))
    const ref = new Float32Array(n * 2)
    const idx = new Float32Array(n)
    const cat = new Float32Array(n)
    for (let i = 0; i < n; i++) {
      ref[i * 2] = ((i % side) + 0.5) / side
      ref[i * 2 + 1] = (Math.floor(i / side) + 0.5) / side
      idx[i] = i
      cat[i] = points.cats[i]
    }
    const from = new Float32Array(n * 3)
    const doIntro = intro && !this.reduced
    for (let i = 0; i < n; i++) {
      const tx = layout.target[i * 2]
      const ty = layout.target[i * 2 + 1]
      if (doIntro) {
        // A wide, faint haze around the final shape.
        const a = Math.random() * Math.PI * 2
        const r = 0.6 + Math.sqrt(Math.random()) * 1.2
        from[i * 3] = tx * 0.25 + Math.cos(a) * r
        from[i * 3 + 1] = ty * 0.25 + Math.sin(a) * r
      } else {
        from[i * 3] = tx
        from[i * 3 + 1] = ty
      }
    }
    const geom = new THREE.BufferGeometry()
    geom.setAttribute('position', new THREE.BufferAttribute(from, 3))
    geom.setAttribute('aTarget', new THREE.BufferAttribute(Float32Array.from(layout.target), 2))
    geom.setAttribute('aDelay', new THREE.BufferAttribute(Float32Array.from(layout.delay), 1))
    geom.setAttribute('aRef', new THREE.BufferAttribute(ref, 2))
    geom.setAttribute('aIdx', new THREE.BufferAttribute(idx, 1))
    geom.setAttribute('aCat', new THREE.BufferAttribute(cat, 1))
    geom.setAttribute('aColor', new THREE.BufferAttribute(Float32Array.from(colors), 3))
    geom.setAttribute('aColorPrev', new THREE.BufferAttribute(Float32Array.from(colors), 3))
    geom.setAttribute('aVis', new THREE.BufferAttribute(new Float32Array(n).fill(1), 1))
    geom.setAttribute('aVisPrev', new THREE.BufferAttribute(new Float32Array(n).fill(1), 1))
    geom.setAttribute('aOrder', new THREE.BufferAttribute(new Float32Array(n), 1))
    // Per-point arc strength, always positive so every path curves the same way.
    const bend = new Float32Array(n)
    for (let i = 0; i < n; i++) bend[i] = 0.1 + Math.random() * 0.12
    geom.setAttribute('aBend', new THREE.BufferAttribute(bend, 1))
    this.bend = bend
    geom.setAttribute('aSel', new THREE.BufferAttribute(new Float32Array(n), 1))
    const heights = new Float32Array(n)
    for (let i = 0; i < n; i++) heights[i] = points.values[i] >= 0 ? points.values[i] : 0
    geom.setAttribute('aHeight', new THREE.BufferAttribute(heights, 1))
    this.heights = heights
    this.selected = new Uint8Array(n)
    this.sel = { amt: 0, target: 0, at: 0, has: false }
    this.unpin()
    geom.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6)
    this.geometry = geom
    this.cloud = new THREE.Points(geom, this.material)
    this.scene.add(this.cloud)
    this.visible = new Uint8Array(n).fill(1)
    this.stopReplay()
    this.target = layout.target
    this.delay = layout.delay

    Object.assign(this.anim, {
      morph: doIntro ? 0 : 1,
      morphDur: INTRO_MS,
      stagger: INTRO_STAGGER,
      color: 1,
      vis: 1,
    })
    this.material.uniforms.uIntro.value = doIntro ? 1 : 0
    this.material.uniforms.uStagger.value = INTRO_STAGGER

    this._initPhysics(side)
    this._buildGrid()
    this.bounds = layout.bounds
    this._buildFloor()
    this.fit(layout.bounds, { animate: false })
    this.basePointSize = n > 50000 ? 2 : n > 15000 ? 2.5 : n > 3000 ? 3.2 : 4.2
  }

  /** Morphs every point to its place in a new layout. */
  setLayout(layout, overlay) {
    if (!this.geometry) return
    const n = this.points.count
    const cur = this._currentPositions()
    const pos = this.geometry.getAttribute('position')
    for (let i = 0; i < n; i++) {
      pos.array[i * 3] = cur[i * 2]
      pos.array[i * 3 + 1] = cur[i * 2 + 1]
    }
    pos.needsUpdate = true
    this._setAttr('aTarget', layout.target)
    this._setAttr('aDelay', layout.delay)
    this.target = layout.target
    this.delay = layout.delay
    this.anim.morph = this.reduced ? 1 : 0
    this.anim.morphDur = MORPH_MS
    this.anim.stagger = MORPH_STAGGER
    this.material.uniforms.uIntro.value = 0
    this.material.uniforms.uStagger.value = MORPH_STAGGER
    this._setHover(-1)
    this.unpin()
    if (this.baseTex) {
      const b = this.baseTex.image.data
      for (let i = 0; i < n; i++) {
        b[i * 4] = layout.target[i * 2]
        b[i * 4 + 1] = layout.target[i * 2 + 1]
      }
      this.baseTex.needsUpdate = true
    }
    this._buildGrid()
    this.prevOverlay = this.reduced ? null : this.overlay
    this.overlay = overlay || null
    this.bounds = layout.bounds
    this._buildFloor()
    this.fit(layout.bounds)
  }

  /** Replaces the overlay without a crossfade (e.g. when a highlight changes). */
  setOverlay(overlay) {
    this.overlay = overlay || null
  }

  setColors(colors) {
    if (!this.geometry) return
    const prev = this.geometry.getAttribute('aColorPrev')
    const curr = this.geometry.getAttribute('aColor')
    const t = Math.min(1, this.anim.color)
    for (let i = 0; i < prev.array.length; i++) prev.array[i] += (curr.array[i] - prev.array[i]) * t
    curr.array.set(colors)
    prev.needsUpdate = curr.needsUpdate = true
    this.anim.color = this.reduced ? 1 : 0
  }

  /** vis: 1 = shown, 0 = filtered out (drawn as a faint ghost). */
  setVisibility(vis) {
    if (!this.geometry) return
    const prev = this.geometry.getAttribute('aVisPrev')
    const curr = this.geometry.getAttribute('aVis')
    const t = smooth(Math.min(1, this.anim.vis))
    for (let i = 0; i < prev.array.length; i++) prev.array[i] += (curr.array[i] - prev.array[i]) * t
    curr.array.set(vis)
    prev.needsUpdate = curr.needsUpdate = true
    this.anim.vis = this.reduced ? 1 : 0
    for (let i = 0; i < vis.length; i++) this.visible[i] = vis[i] > 0.5 ? 1 : 0
    if (this.hover >= 0 && !this.visible[this.hover]) this._setHover(-1)
  }

  /** Brightens one category and dims the rest; null clears it. */
  setFocus(slot, dim = 0.25) {
    const u = this.material.uniforms
    if (slot === null || slot === undefined) {
      this.anim.focusTarget = 0
      return
    }
    const changed = u.uFocusCat.value !== slot || this.anim.focusTarget === 0
    u.uFocusCat.value = slot
    u.uFocusDim.value = dim
    this.anim.focusTarget = 1
    if (changed) this.anim.focusAt = performance.now()
  }

  /** The glow pipeline: additive light, tone map, bloom, background. */
  _buildComposer() {
    try {
      const composer = new EffectComposer(this.renderer)
      composer.addPass(new RenderPass(this.scene, this.camera))
      this.tonemapPass = new ShaderPass(TONEMAP_SHADER)
      composer.addPass(this.tonemapPass)
      this.bloomPass = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.32, 0.4, 0.72)
      composer.addPass(this.bloomPass)
      this.bgPass = new ShaderPass(BACKGROUND_SHADER)
      this.bgPass.uniforms.uVignette.value = this.vignette ? 1 : 0
      composer.addPass(this.bgPass)
      composer.addPass(new OutputPass())
      this.composer = composer
    } catch (e) {
      console.warn('[Scatter] Glow rendering is unavailable:', e.message)
      this.composer = null
    }
  }

  get glowOn() {
    return Boolean(this.composer) && this.glowWanted && this.quality !== 'low'
  }

  _applyPipeline() {
    const glow = this.glowOn
    this.material.blending = glow ? THREE.AdditiveBlending : THREE.NormalBlending
    this.material.uniforms.uLinear.value = glow ? 1 : 0
    this.material.uniforms.uOpacity.value = glow ? this.exposure || 0.9 : 0.88
    this.material.needsUpdate = true
    if (this.bloomPass) this.bloomPass.enabled = this.bloomOn
    // The glow pipeline paints its own background; the flat one shows the page's.
    this.renderer.setClearColor(0x000000, 0)
  }

  // ───────────── exploration: lens, pin, lasso ─────────────

  /** 'pan' (drag moves the view) or 'lasso' (drag draws a selection). */
  setTool(tool) {
    this.tool = tool
    this.lasso = null
    this.renderer.domElement.style.cursor = tool === 'lasso' ? 'crosshair' : ''
  }

  /** Keeps the magnifier on without holding Shift (for touch screens). */
  setLensLocked(on) {
    this.lens.locked = on
  }

  /** The DOM element that should follow the pinned point (an info card). */
  setPinCard(el) {
    this.pinCard = el
  }

  /** Focuses one point: fly to it, pulse rings, lines to its nearest neighbours. */
  pin(i) {
    if (i < 0 || !this.points) return this.unpin()
    const neighbors = this._nearest(i, 6)
    this.pinned = { i, neighbors, at: performance.now() }
    this.material.uniforms.uPin.value = i
    this._setHover(-1)
    if (this.lifted) return this.onPin(i)
    // Frame the point with its neighbours, never zooming out from where we are.
    const x = this.target[i * 2]
    const y = this.target[i * 2 + 1]
    let far = 0
    for (const j of neighbors) far = Math.max(far, Math.hypot(this.target[j * 2] - x, this.target[j * 2 + 1] - y))
    const fit = this.fitHalf || 1
    const half = Math.min(this.viewTarget.half, Math.max(far * 3.2, fit / 40))
    const scale = this.height / (2 * half)
    const { top, right, bottom, left } = this.insets
    this.flyTo({ cx: x - (left - right) / 2 / scale, cy: y + (top - bottom) / 2 / scale, half })
    this.onPin(i)
  }

  unpin() {
    if (!this.pinned) return
    this.pinned = null
    this.material.uniforms.uPin.value = -1
    if (this.pinCard) this.pinCard.style.visibility = 'hidden'
    this.onPin(-1)
  }

  clearSelection() {
    if (!this.geometry || !this.sel.has) return
    this.sel.target = 0
    this.sel.has = false
    this.onSelect(null)
  }

  /** Frames the selected points. */
  fitSelection() {
    if (!this.sel.has) return
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity
    for (let i = 0; i < this.points.count; i++) {
      if (!this.selected[i]) continue
      const x = this.target[i * 2], y = this.target[i * 2 + 1]
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (y < minY) minY = y
      if (y > maxY) maxY = y
    }
    const pad = Math.max(maxX - minX, maxY - minY) * 0.08 + 0.01
    this.fit({ minX: minX - pad, maxX: maxX + pad, minY: minY - pad, maxY: maxY + pad })
  }

  _finishLasso() {
    const poly = this.lasso?.pts
    this.lasso = null
    if (!poly || poly.length < 3) return
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity
    for (const [x, y] of poly) {
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y)
    }
    const n = this.points.count
    const sel = new Uint8Array(n)
    let count = 0
    for (let i = 0; i < n; i++) {
      if (!this.visible[i]) continue
      const [px, py] = this._toScreen(this.target[i * 2], this.target[i * 2 + 1])
      if (px < x0 || px > x1 || py < y0 || py > y1) continue
      if (insidePolygon(px, py, poly)) {
        sel[i] = 1
        count++
      }
    }
    if (!count) return this.clearSelection()
    this.selected = sel
    const a = this.geometry.getAttribute('aSel')
    for (let i = 0; i < n; i++) a.array[i] = sel[i]
    a.needsUpdate = true
    this.sel = { amt: this.sel.has ? this.sel.amt : 0, target: 1, at: performance.now(), has: true }
    this.onSelect(sel, count)
  }

  /** k nearest shown points to point i in the current layout (grid search). */
  _nearest(i, k) {
    const { G, cellStart, items, cellX, cellY } = this.grid
    const x = this.target[i * 2]
    const y = this.target[i * 2 + 1]
    const cx = cellX(x)
    const cy = cellY(y)
    const best = []
    for (let ring = 0; ring < G; ring++) {
      for (let gy = cy - ring; gy <= cy + ring; gy++) {
        for (let gx = cx - ring; gx <= cx + ring; gx++) {
          if (gx < 0 || gy < 0 || gx >= G || gy >= G) continue
          if (Math.max(Math.abs(gx - cx), Math.abs(gy - cy)) !== ring) continue
          const c = gy * G + gx
          for (let m = cellStart[c]; m < cellStart[c + 1]; m++) {
            const j = items[m]
            if (j === i || !this.visible[j]) continue
            const d = Math.hypot(this.target[j * 2] - x, this.target[j * 2 + 1] - y)
            best.push([d, j])
          }
        }
      }
      // One extra ring after reaching k guarantees the true nearest are found.
      if (best.length >= k && ring > 0) {
        best.sort((a, b) => a[0] - b[0])
        if (best.length >= k) return best.slice(0, k).map((b) => b[1])
      }
    }
    best.sort((a, b) => a[0] - b[0])
    return best.slice(0, k).map((b) => b[1])
  }

  /** Where the magnifier draws a world point (mirrors the vertex shader). */
  _lensMap(x, y) {
    const u = this.material.uniforms
    const amt = this.lens.amt
    if (amt < 0.001) return [x, y]
    const dx = x - u.uLensC.value.x
    const dy = y - u.uLensC.value.y
    const r = Math.hypot(dx, dy) / u.uLensR.value
    if (r >= 1 || r < 1e-6) return [x, y]
    const K = u.uLensK.value
    const f = ((K + 1) * r) / (K * r + 1)
    const s = 1 + (f / r - 1) * amt
    return [u.uLensC.value.x + dx * s, u.uLensC.value.y + dy * s]
  }

  /** User toggle: glow where points overlap (on) or flat alpha blending (off). */
  setGlow(on) {
    this.glowWanted = on
    this._applyPipeline()
  }

  /** Steps quality down when this device can't keep up (auto mode only). */
  _governQuality(dt) {
    if (this.quality !== 'auto' || !this.glowOn) return
    this.frameTimes.push(dt * 1000)
    if (this.frameTimes.length < 40) return
    const sorted = [...this.frameTimes].sort((a, b) => a - b)
    const median = sorted[sorted.length >> 1]
    this.frameTimes = []
    if (this.bloomOn && median > 24) {
      this.bloomOn = false
      this._applyPipeline()
    } else if (!this.bloomOn && median > 34) {
      this.quality = 'low'
      this._applyPipeline()
      this.onQualityChange?.('low')
    }
  }

  setPointScale(s) {
    this.pointScale = s
  }
  setRepel(on) {
    this.repel = on
  }
  setReducedMotion(on) {
    this.reduced = on
  }
  setInsets(insets) {
    this.insets = { ...this.insets, ...insets }
  }

  // ───────────── replay ─────────────

  /** order: per-point reveal time in 0..1 (from revealOrder). Starts hidden at p = 0. */
  startReplay(order, onProgress) {
    if (!this.geometry) return
    this._setAttr('aOrder', order)
    this.replay = { order, p: 0, playing: false, duration: 9000, onProgress }
    this.material.uniforms.uReplay.value = 0
    this._setHover(-1)
    onProgress?.(0, false)
  }
  playReplay() {
    if (!this.replay.order || this.reduced) return
    if (this.replay.p >= 1) this.replay.p = 0
    this.replay.playing = true
  }
  pauseReplay() {
    this.replay.playing = false
    this.replay.onProgress?.(this.replay.p, false)
  }
  seekReplay(p) {
    if (!this.replay.order) return
    this.replay.p = Math.min(1, Math.max(0, p))
    this.material.uniforms.uReplay.value = this.replay.p
    this.replay.onProgress?.(this.replay.p, this.replay.playing)
  }
  stopReplay() {
    this.replay = { order: null, p: -1, playing: false, duration: 9000, onProgress: null }
    this.material.uniforms.uReplay.value = -1
  }

  get morphing() {
    return this.anim.morph < 1
  }

  _setAttr(name, arr) {
    const a = this.geometry.getAttribute(name)
    a.array.set(arr)
    a.needsUpdate = true
  }

  /** Where each point is drawn right now (mirrors the vertex shader, without physics). */
  _currentPositions() {
    const n = this.points.count
    const out = new Float32Array(n * 2)
    const pos = this.geometry.getAttribute('position').array
    const t = Math.min(1, this.anim.morph)
    const S = this.anim.stagger
    for (let i = 0; i < n; i++) {
      if (t >= 1) {
        out[i * 2] = this.target[i * 2]
        out[i * 2 + 1] = this.target[i * 2 + 1]
        continue
      }
      const ax = pos[i * 3]
      const ay = pos[i * 3 + 1]
      const e = easeMorph(Math.min(1, Math.max(0, (t - this.delay[i] * S) / (1 - S))))
      const dx = this.target[i * 2] - ax
      const dy = this.target[i * 2 + 1] - ay
      const bump = this.bend[i] * 4 * e * (1 - e)
      out[i * 2] = ax + dx * e - dy * bump
      out[i * 2 + 1] = ay + dy * e + dx * bump
    }
    return out
  }

  // ───────────── physics ─────────────

  _initPhysics(side) {
    try {
      const gpu = new GPUComputationRenderer(side, side, this.renderer)
      const base = gpu.createTexture()
      const dyn = gpu.createTexture()
      const b = base.image.data
      for (let i = 0; i < this.points.count; i++) {
        b[i * 4] = this.target[i * 2]
        b[i * 4 + 1] = this.target[i * 2 + 1]
      }
      for (let i = this.points.count; i < side * side; i++) b[i * 4] = b[i * 4 + 1] = 1e5
      const v = gpu.addVariable('textureDyn', DYN_SHADER, dyn)
      gpu.setVariableDependencies(v, [v])
      Object.assign(v.material.uniforms, {
        tBase: { value: base },
        uMouse: { value: new THREE.Vector2(1e5, 1e5) },
        uRadius: { value: 0.1 },
        uStrength: { value: 0 },
        uDt: { value: 1 / 60 },
        uStiffness: { value: 70 },
        uDamping: { value: 7.5 },
      })
      const err = gpu.init()
      if (err) throw new Error(err)
      this.gpu = gpu
      this.dynVar = v
      this.baseTex = base
      this.material.uniforms.uUseDyn.value = 1
    } catch (e) {
      console.warn('[Scatter] Cursor physics is off (GPU compute is unavailable):', e.message)
      this.gpu = null
      this.material.uniforms.uUseDyn.value = 0
    }
  }

  _stepPhysics(dt) {
    if (!this.gpu) return
    const u = this.dynVar.material.uniforms
    const m = this.mouse
    const wpp = this._worldPerPixel()
    const moved = Math.hypot(m.px - m.lastPx, m.py - m.lastPy)
    m.lastPx = m.px
    m.lastPy = m.py
    const active =
      m.inside && !this.dragging && this.repel && !this.reduced && !this.morphing && this.lens.amt < 0.01 && !this.lasso && !this.lifted
    const target = active ? Math.min(1, moved / 6) : 0
    m.speed += (target - m.speed) * (target > m.speed ? 0.5 : 0.12)
    const radius = REPEL_RADIUS_PX * wpp
    const [wx, wy] = this._toWorld(m.px, m.py)
    u.uMouse.value.set(wx, wy)
    u.uRadius.value = radius
    u.uStrength.value = m.speed * radius * 90
    this.material.uniforms.uRadius.value = radius
    const h = Math.min(dt, 1 / 30) / 2
    u.uDt.value = h
    this.gpu.compute()
    this.gpu.compute()
    this.material.uniforms.tDyn.value = this.gpu.getCurrentRenderTarget(this.dynVar).texture
  }

  // ───────────── picking ─────────────

  _buildGrid() {
    const pos = this.target
    const count = this.points.count
    const b = boundsOfTarget(pos, count)
    const G = Math.max(16, Math.min(256, Math.round(Math.sqrt(count / 4))))
    const spanX = b.maxX - b.minX || 1
    const spanY = b.maxY - b.minY || 1
    const cellX = (v) => Math.min(G - 1, Math.max(0, Math.floor(((v - b.minX) / spanX) * G)))
    const cellY = (v) => Math.min(G - 1, Math.max(0, Math.floor(((v - b.minY) / spanY) * G)))
    const cellStart = new Int32Array(G * G + 1)
    const cellOf = new Int32Array(count)
    for (let i = 0; i < count; i++) {
      const c = cellY(pos[i * 2 + 1]) * G + cellX(pos[i * 2])
      cellOf[i] = c
      cellStart[c + 1]++
    }
    for (let c = 0; c < G * G; c++) cellStart[c + 1] += cellStart[c]
    const fill = cellStart.slice(0, G * G)
    const items = new Int32Array(count)
    for (let i = 0; i < count; i++) items[fill[cellOf[i]]++] = i
    this.grid = { G, cellStart, items, cellX, cellY }
  }

  _pick(px, py) {
    if (!this.points || !this.grid || this.morphing) return -1
    if (this.lift.amt > 0.01) return this.lift.amt > 0.99 ? this._pick3D(px, py) : -1
    const [wx, wy] = this._toWorld(px, py)
    if (this.lens.amt > 0.01) return this._pickLens(wx, wy)
    const r = PICK_RADIUS_PX * this._worldPerPixel()
    const { G, cellStart, items, cellX, cellY } = this.grid
    const x0 = cellX(wx - r), x1 = cellX(wx + r), y0 = cellY(wy - r), y1 = cellY(wy + r)
    const pos = this.target
    let best = -1
    let bestD = r * r
    for (let cy = y0; cy <= y1; cy++) {
      for (let cx = x0; cx <= x1; cx++) {
        const c = cy * G + cx
        for (let k = cellStart[c]; k < cellStart[c + 1]; k++) {
          const i = items[k]
          const dx = pos[i * 2] - wx
          const dy = pos[i * 2 + 1] - wy
          const d = dx * dx + dy * dy
          if (d <= bestD && this.visible[i] && (!this.replay.order || this.replay.order[i] <= this.replay.p)) {
            bestD = d
            best = i
          }
        }
      }
    }
    return best
  }

  /** Picking under the magnifier: compare against where points are drawn. */
  _pickLens(wx, wy) {
    const u = this.material.uniforms
    const R = u.uLensR.value
    const lx = u.uLensC.value.x
    const ly = u.uLensC.value.y
    const { G, cellStart, items, cellX, cellY } = this.grid
    const pr = PICK_RADIUS_PX * this._worldPerPixel()
    const x0 = cellX(lx - R - pr), x1 = cellX(lx + R + pr), y0 = cellY(ly - R - pr), y1 = cellY(ly + R + pr)
    let best = -1
    let bestD = pr * pr
    for (let cy = y0; cy <= y1; cy++) {
      for (let cx = x0; cx <= x1; cx++) {
        const c = cy * G + cx
        for (let k = cellStart[c]; k < cellStart[c + 1]; k++) {
          const i = items[k]
          if (!this.visible[i]) continue
          const [mx, my] = this._lensMap(this.target[i * 2], this.target[i * 2 + 1])
          const d = (mx - wx) ** 2 + (my - wy) ** 2
          if (d <= bestD) {
            bestD = d
            best = i
          }
        }
      }
    }
    return best
  }

  _setHover(i) {
    if (i === this.hover) return
    this.hover = i
    this.material.uniforms.uHover.value = i
    this.onHover(i >= 0 ? { index: i, x: this.mouse.px, y: this.mouse.py } : null)
  }

  // ───────────── view ─────────────

  _worldPerPixel(v = this.view) {
    return (2 * v.half) / Math.max(1, this.height)
  }

  _toWorld(px, py, v = this.view) {
    const wpp = this._worldPerPixel(v)
    return [v.cx + (px - this.width / 2) * wpp, v.cy - (py - this.height / 2) * wpp]
  }

  _toScreen(wx, wy, v = this.view) {
    const wpp = this._worldPerPixel(v)
    return [(wx - v.cx) / wpp + this.width / 2, this.height / 2 - (wy - v.cy) / wpp]
  }

  /**
   * Places the camera. Flat: straight down at (cx, cy). Lifted: tilted and turned
   * around the same point by the orbit angles, scaled by the lift amount, so the
   * flat view is exactly the zero-lift case.
   */
  _applyView() {
    const { cx, cy, half } = this.view
    const cz = this.view.cz || 0
    const aspect = this.width / Math.max(1, this.height)
    const cam = this.camera
    const L = this.lift.amt
    const tilt = this.orbit.tilt * L
    const yaw = this.orbit.yaw * L
    const D = 50
    const st = Math.sin(tilt), ct = Math.cos(tilt), sy = Math.sin(yaw), cw = Math.cos(yaw)
    cam.position.set(cx + st * D * sy, cy - st * D * cw, cz + ct * D)
    cam.up.set(-ct * sy, ct * cw, st)
    cam.lookAt(cx, cy, cz)
    cam.left = -half * aspect
    cam.right = half * aspect
    cam.top = half
    cam.bottom = -half
    cam.near = 0.1
    cam.far = 1000
    cam.updateProjectionMatrix()
    cam.updateMatrixWorld()
    this.pv.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse)
    this.material.uniforms.uCamDist.value = D
  }

  /** Screen position (CSS px) of a world point, through the current camera. */
  _project(x, y, z = 0) {
    const e = this.pv.elements
    const X = e[0] * x + e[4] * y + e[8] * z + e[12]
    const Y = e[1] * x + e[5] * y + e[9] * z + e[13]
    const W = e[3] * x + e[7] * y + e[11] * z + e[15] || 1
    return [((X / W) * 0.5 + 0.5) * this.width, (1 - ((Y / W) * 0.5 + 0.5)) * this.height]
  }

  /** Screen position of point i as drawn (including its 3D height). */
  _projectPoint(i) {
    const z = this.lift.amt > 0 ? this.heights[i] * this.material.uniforms.uHeight.value * this.lift.amt : 0
    return this._project(this.target[i * 2], this.target[i * 2 + 1], z)
  }

  get lifted() {
    return this.lift.amt > 0.01 || this.lift.to > 0
  }

  /** Lifts points into 3D by value (or flattens them back). */
  setLift(on) {
    if (!this.points) return
    const to = on ? 1 : 0
    if (this.lift.to === to) return
    this.lift = { amt: this.lift.amt, from: this.lift.amt, to, start: performance.now() }
    if (on) {
      this.orbit = { tilt: 0.95, yaw: -0.55, vt: 0, vy: 0 }
      this.tool = 'pan'
      this.lasso = null
      this.lens.locked = false
      const b = this.bounds
      this.material.uniforms.uHeight.value = 0.7 * Math.max(b.maxX - b.minX, b.maxY - b.minY)
      this.material.uniforms.uDepthRange.value = Math.max(b.maxX - b.minX, b.maxY - b.minY)
    }
    this._setHover(-1)
    if (this.reduced) {
      this.lift.amt = to
      this._applyView()
    }
    this.fit(this.bounds)
  }

  /** A faint floor grid and a height axis, shown only while lifted. */
  _buildFloor() {
    if (this.floor) {
      this.scene.remove(this.floor)
      this.floor.geometry.dispose()
      this.floor.material.dispose()
    }
    const b = this.bounds
    const pts = []
    const N = 10
    for (let k = 0; k <= N; k++) {
      const x = b.minX + ((b.maxX - b.minX) * k) / N
      const y = b.minY + ((b.maxY - b.minY) * k) / N
      pts.push(x, b.minY, 0, x, b.maxY, 0, b.minX, y, 0, b.maxX, y, 0)
    }
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3))
    const m = new THREE.LineBasicMaterial({ color: 0x8a93a8, transparent: true, opacity: 0, depthTest: false })
    this.floor = new THREE.LineSegments(g, m)
    this.floor.renderOrder = -1
    this.floor.visible = false
    this.scene.add(this.floor)
  }

  /** 3D picking: the nearest shown point to the pointer on screen. */
  _pick3D(px, py) {
    const n = this.points.count
    const H = this.material.uniforms.uHeight.value * this.lift.amt
    const e = this.pv.elements
    const W = this.width
    const Hh = this.height
    let best = -1
    let bestD = PICK_RADIUS_PX * PICK_RADIUS_PX
    for (let i = 0; i < n; i++) {
      if (!this.visible[i]) continue
      const x = this.target[i * 2]
      const y = this.target[i * 2 + 1]
      const z = this.heights[i] * H
      const sx = ((e[0] * x + e[4] * y + e[8] * z + e[12]) * 0.5 + 0.5) * W
      const sy = (1 - ((e[1] * x + e[5] * y + e[9] * z + e[13]) * 0.5 + 0.5)) * Hh
      const d = (sx - px) ** 2 + (sy - py) ** 2
      if (d < bestD) {
        bestD = d
        best = i
      }
    }
    return best
  }

  /** Frames a world-space box inside the area not covered by panels. */
  fit(b = this.bounds, { animate = true } = {}) {
    if (this.lift.to > 0) return this._fit3D(b, { animate })
    const { top, right, bottom, left } = this.insets
    const w = Math.max(60, this.width - left - right)
    const h = Math.max(60, this.height - top - bottom)
    const bw = Math.max(1e-6, b.maxX - b.minX)
    const bh = Math.max(1e-6, b.maxY - b.minY)
    const scale = Math.min(w / bw, h / bh) * 0.9 // px per world unit
    const half = this.height / (2 * scale)
    const cx = (b.minX + b.maxX) / 2 - (left - right) / 2 / scale
    const cy = (b.minY + b.maxY) / 2 + (top - bottom) / 2 / scale
    this.fitHalf = half
    this.flyTo({ cx, cy, half }, { animate })
  }

  /**
   * Frames the lifted cloud: projects the 3D box (footprint × height) through the
   * orbit's orientation, then centres and scales that projection in the free area.
   */
  _fit3D(b, { animate = true } = {}) {
    const { top, right: rIn, bottom, left } = this.insets
    const w = Math.max(60, this.width - left - rIn)
    const h = Math.max(60, this.height - top - bottom)
    const t = this.orbit.tilt
    const y = this.orbit.yaw
    const st = Math.sin(t), ct = Math.cos(t), sy = Math.sin(y), cw = Math.cos(y)
    const R = [cw, sy, 0]
    const U = [-ct * sy, ct * cw, st]
    const H = this.material.uniforms.uHeight.value
    const C = [(b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2, H / 2]
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity
    for (const px of [b.minX, b.maxX])
      for (const py of [b.minY, b.maxY])
        for (const pz of [0, H]) {
          const d = [px - C[0], py - C[1], pz - C[2]]
          const sx = d[0] * R[0] + d[1] * R[1] + d[2] * R[2]
          const syy = d[0] * U[0] + d[1] * U[1] + d[2] * U[2]
          x0 = Math.min(x0, sx); x1 = Math.max(x1, sx); y0 = Math.min(y0, syy); y1 = Math.max(y1, syy)
        }
    const scale = Math.min(w / Math.max(1e-6, x1 - x0), h / Math.max(1e-6, y1 - y0)) * 0.9
    const half = this.height / (2 * scale)
    const mx = (x0 + x1) / 2 - (left - rIn) / 2 / scale
    const my = (y0 + y1) / 2 + (top - bottom) / 2 / scale
    this.fitHalf = half
    this.flyTo(
      {
        cx: C[0] + R[0] * mx + U[0] * my,
        cy: C[1] + R[1] * mx + U[1] * my,
        cz: C[2] + R[2] * mx + U[2] * my,
        half,
      },
      { animate },
    )
  }

  /** Moves the camera to a view: instantly, or along the smooth zoom path. */
  flyTo(target, { animate = true } = {}) {
    target = { cz: 0, ...target }
    this.viewTarget = { ...target }
    if (!animate || this.reduced || !this.width) {
      this.flight = null
      this.view = { ...target }
      this._applyView()
      return
    }
    const v = this.view
    const path = zoomPath([v.cx, v.cy, v.half], [target.cx, target.cy, target.half])
    this.flight = { path, start: performance.now(), target: { ...target }, cz0: v.cz || 0 }
  }

  resetView() {
    this.fit(this.bounds)
  }

  /** Frames only the points that are currently shown. */
  fitVisible() {
    if (!this.points) return
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity
    for (let i = 0; i < this.points.count; i++) {
      if (!this.visible[i]) continue
      const x = this.target[i * 2], y = this.target[i * 2 + 1]
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (y < minY) minY = y
      if (y > maxY) maxY = y
    }
    if (minX === Infinity) return
    const pad = Math.max(maxX - minX, maxY - minY) * 0.04 + 0.02
    this.fit({ minX: minX - pad, maxX: maxX + pad, minY: minY - pad, maxY: maxY + pad })
  }

  zoomBy(factor, px = this.width / 2, py = this.height / 2) {
    if (this.flight) {
      this.flight = null
      this.viewTarget = { ...this.view }
    }
    const t = this.viewTarget
    // In 3D, zoom about the centre of the view (screen-to-floor mapping doesn't apply).
    const [wx, wy] = this.lifted ? [t.cx, t.cy] : this._toWorld(px, py, t)
    const fit = this.fitHalf || 1
    const next = Math.min(fit * 3, Math.max(fit / 400, t.half * factor))
    const k = next / t.half
    this.viewTarget = { cx: wx + (t.cx - wx) * k, cy: wy + (t.cy - wy) * k, half: next, cz: t.cz || 0 }
    if (this.reduced) {
      this.view = { ...this.viewTarget }
      this._applyView()
    }
  }

  _stepCamera(dt) {
    if (this.flight) {
      const f = this.flight
      const t = Math.min(1, (performance.now() - f.start) / f.path.ms)
      const e = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2
      const [cx, cy, half] = t >= 1 ? [f.target.cx, f.target.cy, f.target.half] : f.path.at(e)
      this.view = { cx, cy, half, cz: f.cz0 + (f.target.cz - f.cz0) * e }
      this._applyView()
      if (t >= 1) this.flight = null
      return
    }
    const v = this.view
    const t = this.viewTarget
    const k = 1 - Math.exp(-dt * 9)
    const dHalf = Math.log(t.half / v.half)
    if (Math.abs(dHalf) < 1e-4 && Math.abs(t.cx - v.cx) < v.half * 1e-4 && Math.abs(t.cy - v.cy) < v.half * 1e-4) {
      if (v.cx !== t.cx || v.cy !== t.cy || v.half !== t.half) {
        this.view = { ...t }
        this._applyView()
      }
      return
    }
    v.half = v.half * Math.exp(dHalf * k)
    v.cx += (t.cx - v.cx) * k
    v.cy += (t.cy - v.cy) * k
    v.cz = (v.cz || 0) + ((t.cz || 0) - (v.cz || 0)) * k
    this._applyView()
  }

  resize() {
    const w = this.container.clientWidth || 1
    const h = this.container.clientHeight || 1
    const first = !this.width
    this.width = w
    this.height = h
    this.renderer.setSize(w, h, false)
    if (this.composer) {
      this.composer.setPixelRatio(this.renderer.getPixelRatio())
      this.composer.setSize(w, h)
      this.bgPass.uniforms.uAspect.value = w / Math.max(1, h)
    }
    this.renderer.domElement.style.width = w + 'px'
    this.renderer.domElement.style.height = h + 'px'
    const dpr = this.renderer.getPixelRatio()
    this.overlayCanvas.width = Math.round(w * dpr)
    this.overlayCanvas.height = Math.round(h * dpr)
    this.overlayCanvas.style.width = w + 'px'
    this.overlayCanvas.style.height = h + 'px'
    // First size: frame the data. Later resizes keep the user's zoom and pan.
    if (first) this.fit(this.bounds, { animate: false })
    else this._applyView()
  }

  // ───────────── input ─────────────

  _bind() {
    const el = this.renderer.domElement
    const pointers = new Map()
    let pinch = null
    let downAt = null
    const local = (e) => {
      const r = el.getBoundingClientRect()
      return [e.clientX - r.left, e.clientY - r.top]
    }
    const panBy = (dx, dy) => {
      this.flight = null
      const wpp = this._worldPerPixel()
      this.view.cx -= dx * wpp
      this.view.cy += dy * wpp
      this.viewTarget = { ...this.view }
      this._applyView()
    }

    this._onMove = (e) => {
      const [x, y] = local(e)
      if (this.lasso) {
        const last = this.lasso.pts[this.lasso.pts.length - 1]
        if (Math.hypot(x - last[0], y - last[1]) > 3) this.lasso.pts.push([x, y])
        this.mouse.px = x
        this.mouse.py = y
        return
      }
      if (pointers.has(e.pointerId)) {
        const prev = pointers.get(e.pointerId)
        pointers.set(e.pointerId, [x, y])
        if (pointers.size === 2) {
          const [a, b] = [...pointers.values()]
          const dist = Math.hypot(a[0] - b[0], a[1] - b[1])
          const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
          if (pinch) {
            this.zoomBy(pinch / dist, mid[0], mid[1])
            this.view = { ...this.viewTarget }
            this._applyView()
          }
          pinch = dist
        } else if (this.dragging && this.lifted) {
          // Orbit: drag turns and tilts the lifted cloud; release keeps the spin going.
          const o = this.orbit
          o.vy = -(x - prev[0]) * 0.008
          o.vt = -(y - prev[1]) * 0.006
          o.yaw += o.vy
          o.tilt = Math.min(1.35, Math.max(0.12, o.tilt + o.vt))
          this._applyView()
        } else if (this.dragging) panBy(x - prev[0], y - prev[1])
      }
      this.mouse.inside = true
      this.mouse.px = x
      this.mouse.py = y
      if (!this.dragging) {
        if (this.lift.amt > 0.01) this.pendingPick = [x, y]
        else this._setHover(this._pick(x, y))
      }
    }
    this._onDown = (e) => {
      el.setPointerCapture(e.pointerId)
      const p = local(e)
      if (this.tool === 'lasso' && pointers.size === 0 && !this.lifted) {
        this.lasso = { pts: [p] }
        this._setHover(-1)
        pointers.set(e.pointerId, p)
        return
      }
      pointers.set(e.pointerId, p)
      downAt = pointers.size === 1 ? p : null
      this.dragging = true
      el.style.cursor = 'grabbing'
      this._setHover(-1)
      pinch = null
    }
    this._onUp = (e) => {
      const p = local(e)
      pointers.delete(e.pointerId)
      if (this.lasso) {
        this._finishLasso()
        return
      }
      if (pointers.size === 0) {
        this.dragging = false
        el.style.cursor = this.tool === 'lasso' ? 'crosshair' : ''
        // A click or tap without dragging focuses the point under it, or clears focus.
        if (downAt && Math.hypot(p[0] - downAt[0], p[1] - downAt[1]) < 6) {
          this.mouse.px = p[0]
          this.mouse.py = p[1]
          const hit = this._pick(p[0], p[1])
          if (hit >= 0) this.pin(hit)
          else this.unpin()
        }
      }
      downAt = null
      pinch = null
    }
    this._onLeave = () => {
      this.mouse.inside = false
      if (!this.dragging) this._setHover(-1)
    }
    this._onWheel = (e) => {
      e.preventDefault()
      const [x, y] = local(e)
      const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY
      this.zoomBy(Math.exp(dy * 0.0016), x, y)
    }
    this._onDbl = (e) => {
      if (this.lifted) return
      const [x, y] = local(e)
      this.zoomBy(1 / 2.5, x, y)
    }
    el.addEventListener('pointermove', this._onMove)
    el.addEventListener('pointerdown', this._onDown)
    el.addEventListener('pointerup', this._onUp)
    el.addEventListener('pointercancel', this._onUp)
    el.addEventListener('pointerleave', this._onLeave)
    el.addEventListener('wheel', this._onWheel, { passive: false })
    el.addEventListener('dblclick', this._onDbl)
    this._onKey = (e) => {
      if (e.key !== 'Shift') return
      if (e.target.closest?.('input, textarea, select, [contenteditable]')) return
      this.lens.on = e.type === 'keydown' && !this.lifted
    }
    window.addEventListener('keydown', this._onKey)
    window.addEventListener('keyup', this._onKey)
  }

  // ───────────── frame ─────────────

  _tick = (ts) => {
    this._raf = requestAnimationFrame(this._tick)
    this.timer.update(ts)
    const dt = Math.min(0.1, this.timer.getDelta())
    const a = this.anim
    const u = this.material.uniforms
    this._stepCamera(dt)
    this._stepLift(dt)

    if (this.cloud) {
      if (a.morph < 1) {
        a.morph = Math.min(1, a.morph + (dt * 1000) / a.morphDur)
        if (a.morph >= 1) {
          u.uIntro.value = 0
          this.prevOverlay = null
          this.onMorphEnd()
        }
      }
      a.color = Math.min(1, a.color + (dt * 1000) / COLOR_MS)
      a.vis = Math.min(1, a.vis + (dt * 1000) / VIS_MS)
      a.focus += (a.focusTarget - a.focus) * (1 - Math.exp(-dt * (this.reduced ? 60 : 12)))
      const age = (performance.now() - a.focusAt) / 1000
      u.uPulse.value = this.reduced || a.focusTarget === 0 ? 0 : 0.5 * Math.exp(-age * 3.2) * Math.abs(Math.sin(age * 7))
      const rp = this.replay
      if (rp.order && rp.playing) {
        rp.p = Math.min(1, rp.p + (dt * 1000) / rp.duration)
        if (rp.p >= 1) rp.playing = false
        u.uReplay.value = rp.p
        rp.onProgress?.(rp.p, rp.playing)
      }
      u.uMorph.value = a.morph
      u.uMorphStep.value = (TRAIL_SEC * 1000) / a.morphDur
      u.uTrailSec.value = this.reduced ? 0 : TRAIL_SEC
      u.uWpp.value = this._worldPerPixel()
      u.uDpr.value = this.renderer.getPixelRatio()
      u.uColorT.value = a.color
      u.uVisT.value = a.vis
      u.uFocusAmt.value = a.focus
      // Magnifier follows the pointer and eases in and out.
      const lensWanted = (this.lens.on || this.lens.locked) && this.mouse.inside && !this.morphing ? 1 : 0
      this.lens.amt += (lensWanted - this.lens.amt) * (this.reduced ? 1 : 1 - Math.exp(-dt * 14))
      if (this.lens.amt < 0.002) this.lens.amt = 0
      u.uLens.value = this.lens.amt
      if (this.lens.amt > 0) {
        const [lx, ly] = this._toWorld(this.mouse.px, this.mouse.py)
        u.uLensC.value.set(lx, ly)
        u.uLensR.value = 130 * this._worldPerPixel()
      }
      // Selection eases in, with one pulse when it changes.
      const sl = this.sel
      sl.amt += (sl.target - sl.amt) * (this.reduced ? 1 : 1 - Math.exp(-dt * 10))
      const sAge = (performance.now() - sl.at) / 1000
      u.uSelAmt.value = sl.amt
      u.uSelPulse.value = this.reduced || !sl.has ? 0 : 0.45 * Math.exp(-sAge * 3) * Math.abs(Math.sin(sAge * 8))
      const zoom = (this.fitHalf || 1) / this.view.half
      const dpr = this.renderer.getPixelRatio()
      u.uSize.value = this.basePointSize * this.pointScale * Math.min(4, Math.max(0.7, Math.pow(zoom, 0.45))) * dpr
      // Overview: the further out and the denser the data, the softer the dots.
      const dense = Math.min(1, Math.max(0.3, this.points.count / 8000))
      const overview = this.glowOn ? Math.min(1, Math.max(0, (1.25 - zoom) / 0.75)) * dense : 0
      u.uSpread.value = 1 + 1.6 * overview
      // Auto-exposure: how much of the plot the dots would cover if spread evenly.
      // Crowded views lower each point's intensity so density reads as graded glow.
      if (this.glowOn) {
        const wpp = this._worldPerPixel()
        const b = this.bounds
        const areaPx = Math.max(1, ((b.maxX - b.minX) / wpp) * ((b.maxY - b.minY) / wpp)) * dpr * dpr
        const r = (u.uSize.value * u.uSpread.value) / 2
        const coverage = (this.points.count * Math.PI * r * r) / areaPx
        const target = Math.min(0.9, Math.max(0.2, 0.9 / Math.sqrt(Math.max(1, coverage * 1.6))))
        this.exposure = this.exposure ? this.exposure + (target - this.exposure) * Math.min(1, dt * 4) : target
        u.uOpacity.value = this.exposure
      }
      this._stepPhysics(dt)
      this._governQuality(dt)
    }
    if (this.glowOn) this.composer.render(dt)
    else this.renderer.render(this.scene, this.camera)
    this._drawOverlay()
  }

  _stepLift(dt) {
    const l = this.lift
    let changed = false
    if (l.amt !== l.to) {
      const t = this.reduced ? 1 : Math.min(1, (performance.now() - l.start) / 1300)
      const e = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2
      l.amt = t >= 1 ? l.to : l.from + (l.to - l.from) * e
      changed = true
    }
    const o = this.orbit
    if (l.amt > 0 && !this.dragging && (Math.abs(o.vy) > 1e-5 || Math.abs(o.vt) > 1e-5) && !this.reduced) {
      const k = Math.exp(-dt * 3)
      o.vy *= k
      o.vt *= k
      o.yaw += o.vy
      o.tilt = Math.min(1.35, Math.max(0.12, o.tilt + o.vt))
      changed = true
    }
    const u = this.material.uniforms
    u.uLift.value = l.amt
    if (this.floor) {
      this.floor.visible = l.amt > 0.01
      this.floor.material.opacity = 0.35 * l.amt
    }
    if (changed) this._applyView()
    if (this.pendingPick && l.amt > 0.99 && !this.morphing) {
      const [x, y] = this.pendingPick
      this.pendingPick = null
      this._setHover(this._pick3D(x, y))
    }
  }

  _drawOverlay() {
    const ctx = this.ctx
    const dpr = this.renderer.getPixelRatio()
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, this.width, this.height)
    if (!this.cloud) return
    if (this.lift.amt < 0.99) this._drawLayoutOverlay(ctx, 1 - this.lift.amt)
    ctx.globalAlpha = 1
    if (this.lift.amt > 0.5) this._drawHeightAxis(ctx, (this.lift.amt - 0.5) * 2)
    this._drawExploration(ctx)
  }

  /** Lens ring, pinned-point rings and neighbour lines, lasso outline, pin card. */
  _drawExploration(ctx) {
    const now = performance.now()
    if (this.lens.amt > 0.01) {
      ctx.globalAlpha = this.lens.amt
      ctx.strokeStyle = 'rgba(232, 236, 243, 0.55)'
      ctx.lineWidth = 1.2
      ctx.beginPath()
      ctx.arc(this.mouse.px, this.mouse.py, 130, 0, Math.PI * 2)
      ctx.stroke()
      ctx.globalAlpha = 1
    }
    if (this.pinned) {
      const { i, neighbors, at } = this.pinned
      const age = (now - at) / 1000
      const [px, py] = this._projectPoint(i)
      // Neighbour lines draw outward one after another.
      neighbors.forEach((j, k) => {
        const t = this.reduced ? 1 : Math.min(1, Math.max(0, (age - 0.25 - k * 0.07) / 0.45))
        if (t <= 0) return
        const e = 1 - Math.pow(1 - t, 3)
        const [qx, qy] = this._projectPoint(j)
        ctx.strokeStyle = 'rgba(232, 236, 243, 0.5)'
        ctx.lineWidth = 1
        ctx.beginPath()
        ctx.moveTo(px, py)
        ctx.lineTo(px + (qx - px) * e, py + (qy - py) * e)
        ctx.stroke()
        if (t >= 1) {
          ctx.beginPath()
          ctx.arc(qx, qy, 5, 0, Math.PI * 2)
          ctx.stroke()
        }
      })
      // Three expanding rings, then a steady one.
      if (!this.reduced) {
        for (let r = 0; r < 3; r++) {
          const t = age - r * 0.18
          if (t < 0 || t > 1.1) continue
          ctx.strokeStyle = `rgba(232, 236, 243, ${0.6 * (1 - t / 1.1)})`
          ctx.lineWidth = 1.5
          ctx.beginPath()
          ctx.arc(px, py, 8 + t * 46, 0, Math.PI * 2)
          ctx.stroke()
        }
      }
      ctx.strokeStyle = 'rgba(232, 236, 243, 0.9)'
      ctx.lineWidth = 1.5
      ctx.beginPath()
      ctx.arc(px, py, 11, 0, Math.PI * 2)
      ctx.stroke()
      this._placePinCard(px, py)
    }
    if (this.lasso && this.lasso.pts.length > 1) {
      const pts = this.lasso.pts
      ctx.beginPath()
      ctx.moveTo(pts[0][0], pts[0][1])
      for (const [x, y] of pts) ctx.lineTo(x, y)
      ctx.closePath()
      ctx.fillStyle = 'rgba(232, 236, 243, 0.06)'
      ctx.fill()
      ctx.setLineDash([6, 5])
      ctx.lineDashOffset = -((now / 40) % 11)
      ctx.strokeStyle = 'rgba(232, 236, 243, 0.85)'
      ctx.lineWidth = 1.2
      ctx.stroke()
      ctx.setLineDash([])
    }
  }

  /** Keeps the pinned point's info card beside it, on whichever side has room. */
  _placePinCard(px, py) {
    const el = this.pinCard
    if (!el) return
    const w = el.offsetWidth
    const h = el.offsetHeight
    const right = this.width - this.insets.right
    let x = px + 22
    if (x + w > right - 8) x = px - 22 - w
    const y = Math.min(this.height - h - 8, Math.max(8, py - h / 2))
    el.style.transform = `translate(${Math.round(Math.max(8, x))}px, ${Math.round(y)}px)`
    el.style.visibility = px < -20 || py < -20 || px > this.width + 20 || py > this.height + 20 ? 'hidden' : 'visible'
  }

  /** In 3D: a vertical line at the floor's corner, labelled with the value range. */
  _drawHeightAxis(ctx, alpha) {
    const b = this.bounds
    const H = this.material.uniforms.uHeight.value * this.lift.amt
    const [x0, y0] = this._project(b.minX, b.minY, 0)
    const [x1, y1] = this._project(b.minX, b.minY, H)
    ctx.globalAlpha = alpha
    ctx.strokeStyle = 'rgba(232, 236, 243, 0.55)'
    ctx.lineWidth = 1.2
    ctx.beginPath()
    ctx.moveTo(x0, y0)
    ctx.lineTo(x1, y1)
    ctx.stroke()
    const label = this.heightLabel
    if (label) {
      ctx.font = '600 12px "IBM Plex Sans", system-ui, sans-serif'
      ctx.fillStyle = '#e8ecf3'
      ctx.textAlign = 'center'
      ctx.fillText(label.name, x1, y1 - 22)
      ctx.font = '400 11px "IBM Plex Sans", system-ui, sans-serif'
      ctx.fillStyle = '#8a93a8'
      ctx.fillText(label.max, x1, y1 - 8)
      ctx.fillText(label.min, x0, y0 + 16)
    }
    ctx.globalAlpha = 1
  }

  /** Labels for the height axis: { name, min, max } as display strings. */
  setHeightLabel(label) {
    this.heightLabel = label
  }

  _drawLayoutOverlay(ctx, fade = 1) {
    const p = this.anim.morph
    const intro = this.material.uniforms.uIntro.value > 0.5
    let draw = this.overlay
    let alpha = 1
    if (p < 1) {
      if (this.prevOverlay && p < 0.5) {
        draw = this.prevOverlay
        alpha = 1 - p * 2
      } else alpha = intro ? Math.max(0, p * 2 - 1) : Math.max(0, p * 2 - 1)
    }
    alpha *= fade
    if (!draw || alpha <= 0) return
    draw(ctx, {
      W: this.width,
      H: this.height,
      insets: this.insets,
      alpha,
      toScreen: (x, y) => this._toScreen(x, y),
      toWorld: (x, y) => this._toWorld(x, y),
    })
  }

  // ───────────── teardown ─────────────

  _disposeCloud() {
    if (this.cloud) this.scene.remove(this.cloud)
    this.geometry?.dispose()
    this.gpu?.dispose()
    this.baseTex?.dispose()
    this.cloud = this.geometry = this.gpu = this.baseTex = null
  }

  dispose() {
    cancelAnimationFrame(this._raf)
    this.timer.dispose()
    this._ro.disconnect()
    const el = this.renderer.domElement
    el.removeEventListener('pointermove', this._onMove)
    el.removeEventListener('pointerdown', this._onDown)
    el.removeEventListener('pointerup', this._onUp)
    el.removeEventListener('pointercancel', this._onUp)
    el.removeEventListener('pointerleave', this._onLeave)
    el.removeEventListener('wheel', this._onWheel)
    el.removeEventListener('dblclick', this._onDbl)
    window.removeEventListener('keydown', this._onKey)
    window.removeEventListener('keyup', this._onKey)
    this._disposeCloud()
    this.floor?.geometry.dispose()
    this.floor?.material.dispose()
    this.composer?.dispose()
    this.material.dispose()
    this.renderer.dispose()
    el.remove()
    this.overlayCanvas.remove()
  }
}

function boundsOfTarget(pos, n) {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity
  for (let i = 0; i < n; i++) {
    const x = pos[i * 2], y = pos[i * 2 + 1]
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (y < minY) minY = y
    if (y > maxY) maxY = y
  }
  return n ? { minX, maxX, minY, maxY } : { minX: -1, maxX: 1, minY: -1, maxY: 1 }
}

/** Even-odd point-in-polygon test (screen pixels). */
function insidePolygon(x, y, poly) {
  let inside = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i]
    const [xj, yj] = poly[j]
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside
  }
  return inside
}
