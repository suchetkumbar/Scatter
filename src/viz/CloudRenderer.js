import * as THREE from 'three'
import { GPUComputationRenderer } from 'three/examples/jsm/misc/GPUComputationRenderer.js'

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

  varying vec3  vColor;
  varying float vAlpha;
  varying float vHover;

  float easeInOut(float t) {
    return t < 0.5 ? 4.0 * t * t * t : 1.0 - pow(-2.0 * t + 2.0, 3.0) / 2.0;
  }

  void main() {
    float lt = clamp((uMorph - aDelay * uStagger) / (1.0 - uStagger), 0.0, 1.0);
    float e = easeInOut(lt);
    vec2 p = mix(position.xy, aTarget, e);
    vec2 off = uUseDyn > 0.5 ? texture2D(tDyn, aRef).xy : vec2(0.0);
    p += off;

    float vis = mix(aVisPrev, aVis, smoothstep(0.0, 1.0, uVisT));
    float intro = uIntro > 0.5 ? e : 1.0;
    // During the assembly, points start as a faint haze and condense as they arrive.
    float alpha = mix(0.07, 1.0, vis) * mix(0.14, 1.0, intro);
    float size = uSize * mix(0.55, 1.0, vis) * mix(0.5, 1.0, intro);
    vec3 col = mix(aColorPrev, aColor, uColorT);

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

    vHover = abs(aIdx - uHover) < 0.5 ? 1.0 : 0.0;
    if (vHover > 0.5) {
      size *= 2.6;
      alpha = 1.0;
    }
    if (alpha < 0.004 || size < 0.05) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      gl_PointSize = 0.0;
      return;
    }
    gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 0.0, 1.0);
    gl_PointSize = size;
    vColor = col;
    vAlpha = alpha;
  }
`

const POINT_FRAG = /* glsl */ `
  uniform float uOpacity;
  varying vec3  vColor;
  varying float vAlpha;
  varying float vHover;

  void main() {
    vec2 c = gl_PointCoord * 2.0 - 1.0;
    float r = dot(c, c);
    if (r > 1.0) discard;
    if (vHover > 0.5) {
      gl_FragColor = vec4(r > 0.62 ? vec3(0.97) : vColor, 1.0);
      return;
    }
    float a = 1.0 - smoothstep(0.55, 1.0, r);
    gl_FragColor = vec4(vColor, a * vAlpha * uOpacity);
  }
`

const REPEL_RADIUS_PX = 80
const PICK_RADIUS_PX = 10
const MORPH_MS = 1150
const MORPH_STAGGER = 0.4
const INTRO_MS = 1900
const INTRO_STAGGER = 0.55
const COLOR_MS = 450
const VIS_MS = 380

const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2)
const smooth = (t) => t * t * (3 - 2 * t)

export class CloudRenderer {
  constructor(container, { onHover, onMorphEnd } = {}) {
    this.container = container
    this.onHover = onHover || (() => {})
    this.onMorphEnd = onMorphEnd || (() => {})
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
        uOpacity: { value: 0.88 },
      },
    })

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
      const e = t >= 1 ? 1 : easeInOut(Math.min(1, Math.max(0, (t - this.delay[i] * S) / (1 - S))))
      out[i * 2] = pos[i * 3] + (this.target[i * 2] - pos[i * 3]) * e
      out[i * 2 + 1] = pos[i * 3 + 1] + (this.target[i * 2 + 1] - pos[i * 3 + 1]) * e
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
    const active = m.inside && !this.dragging && this.repel && !this.reduced && !this.morphing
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
    const [wx, wy] = this._toWorld(px, py)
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

  _applyView() {
    const { cx, cy, half } = this.view
    const aspect = this.width / Math.max(1, this.height)
    const cam = this.camera
    cam.left = cx - half * aspect
    cam.right = cx + half * aspect
    cam.top = cy + half
    cam.bottom = cy - half
    cam.updateProjectionMatrix()
  }

  /** Frames a world-space box inside the area not covered by panels. */
  fit(b = this.bounds, { animate = true } = {}) {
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
    this.viewTarget = { cx, cy, half }
    if (!animate || this.reduced) {
      this.view = { ...this.viewTarget }
      this._applyView()
    }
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
    const t = this.viewTarget
    const [wx, wy] = this._toWorld(px, py, t)
    const fit = this.fitHalf || 1
    const next = Math.min(fit * 3, Math.max(fit / 400, t.half * factor))
    const k = next / t.half
    this.viewTarget = { cx: wx + (t.cx - wx) * k, cy: wy + (t.cy - wy) * k, half: next }
    if (this.reduced) {
      this.view = { ...this.viewTarget }
      this._applyView()
    }
  }

  _stepCamera(dt) {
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
    this._applyView()
  }

  resize() {
    const w = this.container.clientWidth || 1
    const h = this.container.clientHeight || 1
    const first = !this.width
    this.width = w
    this.height = h
    this.renderer.setSize(w, h, false)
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
      const wpp = this._worldPerPixel()
      this.view.cx -= dx * wpp
      this.view.cy += dy * wpp
      this.viewTarget = { ...this.view }
      this._applyView()
    }

    this._onMove = (e) => {
      const [x, y] = local(e)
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
        } else if (this.dragging) panBy(x - prev[0], y - prev[1])
      }
      this.mouse.inside = true
      this.mouse.px = x
      this.mouse.py = y
      if (!this.dragging) this._setHover(this._pick(x, y))
    }
    this._onDown = (e) => {
      el.setPointerCapture(e.pointerId)
      const p = local(e)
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
      if (pointers.size === 0) {
        this.dragging = false
        el.style.cursor = ''
        if (downAt && Math.hypot(p[0] - downAt[0], p[1] - downAt[1]) < 6) {
          this.mouse.px = p[0]
          this.mouse.py = p[1]
          this._setHover(this._pick(p[0], p[1]))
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
  }

  // ───────────── frame ─────────────

  _tick = (ts) => {
    this._raf = requestAnimationFrame(this._tick)
    this.timer.update(ts)
    const dt = Math.min(0.1, this.timer.getDelta())
    const a = this.anim
    const u = this.material.uniforms
    this._stepCamera(dt)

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
      u.uColorT.value = a.color
      u.uVisT.value = a.vis
      u.uFocusAmt.value = a.focus
      const zoom = (this.fitHalf || 1) / this.view.half
      const dpr = this.renderer.getPixelRatio()
      u.uSize.value = this.basePointSize * this.pointScale * Math.min(4, Math.max(0.7, Math.pow(zoom, 0.45))) * dpr
      this._stepPhysics(dt)
    }
    this.renderer.render(this.scene, this.camera)
    this._drawOverlay()
  }

  _drawOverlay() {
    const ctx = this.ctx
    const dpr = this.renderer.getPixelRatio()
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, this.width, this.height)
    if (!this.cloud) return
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
    this._disposeCloud()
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
