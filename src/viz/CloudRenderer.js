import * as THREE from 'three'
import { GPUComputationRenderer } from 'three/examples/jsm/misc/GPUComputationRenderer.js'

/*
 * Renders a 2D particle cloud with THREE.Points.
 *
 * Interaction physics: every point has an offset and a velocity, stored in a
 * float texture (one texel per point) and stepped on the GPU each frame as a
 * damped spring: a = -k·offset - c·velocity + push(cursor). The points' vertex
 * shader reads that texture and moves each point by its offset, so a cursor
 * sweeping through the cloud shoves points outward and they spring back.
 * The push scales with cursor speed, so a resting cursor lets points settle
 * and hovering a point to read its tooltip stays easy.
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
    vel += acc * uDt;                 // semi-implicit Euler: stable for stiff springs
    off += vel * uDt;
    // Never let a point fly further than ~1.5 radii.
    float m = length(off);
    float lim = uRadius * 1.5;
    if (m > lim) off *= lim / m;
    gl_FragColor = vec4(off, vel);
  }
`

const POINT_VERT = /* glsl */ `
  attribute vec2  aRef;
  attribute vec3  aColor;
  attribute float aValue;
  attribute float aCat;
  attribute float aIdx;

  uniform sampler2D tDyn;
  uniform float uUseDyn;
  uniform float uSize;
  uniform float uRadius;
  uniform vec2  uRange;
  uniform float uCatMask[9];
  uniform float uHover;

  varying vec3  vColor;
  varying float vHover;

  void main() {
    bool visible = true;
    if (aValue >= 0.0 && (aValue < uRange.x - 1e-6 || aValue > uRange.y + 1e-6)) visible = false;
    if (aCat >= 0.0) {
      int ci = int(aCat + 0.5);
      if (uCatMask[ci] < 0.5) visible = false;
    }
    if (!visible) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      gl_PointSize = 0.0;
      return;
    }

    vec2 off = uUseDyn > 0.5 ? texture2D(tDyn, aRef).xy : vec2(0.0);
    vec4 mv = modelViewMatrix * vec4(position.xy + off, 0.0, 1.0);
    gl_Position = projectionMatrix * mv;

    float energy = clamp(length(off) / max(uRadius, 1e-6), 0.0, 1.0);
    vColor = mix(aColor, vec3(1.0), energy * 0.45);   // pushed points glow a little
    vHover = abs(aIdx - uHover) < 0.5 ? 1.0 : 0.0;
    gl_PointSize = uSize * (1.0 + energy * 0.6) * (vHover > 0.5 ? 2.6 : 1.0);
  }
`

const POINT_FRAG = /* glsl */ `
  uniform float uOpacity;
  varying vec3  vColor;
  varying float vHover;

  void main() {
    vec2 c = gl_PointCoord * 2.0 - 1.0;
    float r = dot(c, c);
    if (r > 1.0) discard;
    if (vHover > 0.5) {
      // Hovered point: solid fill with a 2px-ish surface-coloured ring.
      vec3 col = r > 0.62 ? vec3(0.97) : vColor;
      gl_FragColor = vec4(col, 1.0);
      return;
    }
    float a = 1.0 - smoothstep(0.55, 1.0, r);
    gl_FragColor = vec4(vColor, a * uOpacity);
  }
`

const REPEL_RADIUS_PX = 80
const PICK_RADIUS_PX = 10

export class CloudRenderer {
  constructor(container, { onHover } = {}) {
    this.container = container
    this.onHover = onHover || (() => {})
    this.repel = true
    this.points = null
    this.filter = { range: [0, 1], catMask: new Array(9).fill(true) }
    this.hover = -1
    this.mouse = { inside: false, px: 0, py: 0, lastPx: 0, lastPy: 0, speed: 0 }
    this.view = { cx: 0, cy: 0, half: 1, fitHalf: 1 }
    this.basePointSize = 3

    const renderer = new THREE.WebGLRenderer({ antialias: false, alpha: true, powerPreference: 'high-performance' })
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    renderer.setClearColor(0x000000, 0)
    container.appendChild(renderer.domElement)
    renderer.domElement.style.display = 'block'
    renderer.domElement.style.touchAction = 'none'
    this.renderer = renderer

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
        uRange: { value: new THREE.Vector2(0, 1) },
        uCatMask: { value: new Array(9).fill(1) },
        uHover: { value: -1 },
        uOpacity: { value: 0.85 },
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

  setPoints(points, colors) {
    this._disposeCloud()
    this.points = points
    const n = points.count
    this.hover = -1
    if (!n) return

    const geom = new THREE.BufferGeometry()
    const pos = new Float32Array(n * 3)
    for (let i = 0; i < n; i++) {
      pos[i * 3] = points.positions[i * 2]
      pos[i * 3 + 1] = points.positions[i * 2 + 1]
    }
    const side = Math.ceil(Math.sqrt(n))
    const ref = new Float32Array(n * 2)
    const idx = new Float32Array(n)
    for (let i = 0; i < n; i++) {
      ref[i * 2] = ((i % side) + 0.5) / side
      ref[i * 2 + 1] = (Math.floor(i / side) + 0.5) / side
      idx[i] = i
    }
    const cat = new Float32Array(n)
    for (let i = 0; i < n; i++) cat[i] = points.cats[i]
    geom.setAttribute('position', new THREE.BufferAttribute(pos, 3))
    geom.setAttribute('aRef', new THREE.BufferAttribute(ref, 2))
    geom.setAttribute('aIdx', new THREE.BufferAttribute(idx, 1))
    geom.setAttribute('aValue', new THREE.BufferAttribute(points.values, 1))
    geom.setAttribute('aCat', new THREE.BufferAttribute(cat, 1))
    geom.setAttribute('aColor', new THREE.BufferAttribute(colors, 3))
    geom.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6) // never frustum-cull the cloud

    this.geometry = geom
    this.cloud = new THREE.Points(geom, this.material)
    this.scene.add(this.cloud)

    this._initPhysics(side)
    this._buildGrid()
    this.resetView()
    // Spread the cloud a little for large datasets, so dense data stays readable.
    this.basePointSize = n > 50000 ? 2 : n > 15000 ? 2.5 : n > 3000 ? 3.2 : 4.2
  }

  setColors(colors) {
    if (!this.geometry) return
    this.geometry.setAttribute('aColor', new THREE.BufferAttribute(colors, 3))
  }

  setFilter({ range, catMask }) {
    if (range) this.filter.range = range
    if (catMask) this.filter.catMask = catMask
    this.material.uniforms.uRange.value.set(this.filter.range[0], this.filter.range[1])
    this.material.uniforms.uCatMask.value = this.filter.catMask.map((v) => (v ? 1 : 0))
    if (this.hover >= 0 && !this._visible(this.hover)) this._setHover(-1)
  }

  setPointScale(s) {
    this.pointScale = s
  }

  setRepel(on) {
    this.repel = on
  }

  // ───────────── physics ─────────────

  _initPhysics(side) {
    try {
      const gpu = new GPUComputationRenderer(side, side, this.renderer)
      const base = gpu.createTexture()
      const dyn = gpu.createTexture()
      const b = base.image.data
      const p = this.points.positions
      for (let i = 0; i < this.points.count; i++) {
        b[i * 4] = p[i * 2]
        b[i * 4 + 1] = p[i * 2 + 1]
      }
      // Unused texels sit far away so they never react to the cursor.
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
      v.minFilter = v.magFilter = THREE.NearestFilter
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
    // Cursor speed in px/frame, smoothed, mapped to 0..1.
    const moved = Math.hypot(m.px - m.lastPx, m.py - m.lastPy)
    m.lastPx = m.px
    m.lastPy = m.py
    const target = m.inside && !this.dragging && this.repel ? Math.min(1, moved / 6) : 0
    m.speed += (target - m.speed) * (target > m.speed ? 0.5 : 0.12)
    const radius = REPEL_RADIUS_PX * wpp
    const [wx, wy] = this._toWorld(m.px, m.py)
    u.uMouse.value.set(wx, wy)
    u.uRadius.value = radius
    u.uStrength.value = m.speed * radius * 90
    this.material.uniforms.uRadius.value = radius
    // Two fixed sub-steps keep the spring stable even on a slow frame.
    const h = Math.min(dt, 1 / 30) / 2
    u.uDt.value = h
    this.gpu.compute()
    this.gpu.compute()
    this.material.uniforms.tDyn.value = this.gpu.getCurrentRenderTarget(this.dynVar).texture
  }

  // ───────────── picking ─────────────

  _buildGrid() {
    const { positions, count } = this.points
    const G = Math.max(16, Math.min(256, Math.round(Math.sqrt(count / 4))))
    const cellStart = new Int32Array(G * G + 1)
    const cellOf = new Int32Array(count)
    const toCell = (v) => Math.min(G - 1, Math.max(0, Math.floor(((v + 1.05) / 2.1) * G)))
    for (let i = 0; i < count; i++) {
      const c = toCell(positions[i * 2 + 1]) * G + toCell(positions[i * 2])
      cellOf[i] = c
      cellStart[c + 1]++
    }
    for (let c = 0; c < G * G; c++) cellStart[c + 1] += cellStart[c]
    const fill = cellStart.slice(0, G * G)
    const items = new Int32Array(count)
    for (let i = 0; i < count; i++) items[fill[cellOf[i]]++] = i
    this.grid = { G, cellStart, items, toCell }
  }

  _visible(i) {
    const p = this.points
    const v = p.values[i]
    const [lo, hi] = this.filter.range
    if (v >= 0 && (v < lo - 1e-6 || v > hi + 1e-6)) return false
    const c = p.cats[i]
    if (c >= 0 && !this.filter.catMask[c]) return false
    return true
  }

  _pick(px, py) {
    if (!this.points || !this.grid) return -1
    const [wx, wy] = this._toWorld(px, py)
    const r = PICK_RADIUS_PX * this._worldPerPixel()
    const { G, cellStart, items, toCell } = this.grid
    const x0 = toCell(wx - r), x1 = toCell(wx + r), y0 = toCell(wy - r), y1 = toCell(wy + r)
    const pos = this.points.positions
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
          if (d <= bestD && this._visible(i)) {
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

  _worldPerPixel() {
    return (2 * this.view.half) / Math.max(1, this.height)
  }

  _toWorld(px, py) {
    const wpp = this._worldPerPixel()
    return [this.view.cx + (px - this.width / 2) * wpp, this.view.cy - (py - this.height / 2) * wpp]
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

  resetView() {
    const aspect = this.width / Math.max(1, this.height)
    const fit = Math.max(1, 1 / aspect) * 1.12
    this.view = { cx: 0, cy: 0, half: fit, fitHalf: fit }
    this._applyView()
  }

  zoomBy(factor, px = this.width / 2, py = this.height / 2) {
    const v = this.view
    const [wx, wy] = this._toWorld(px, py)
    const next = Math.min(v.fitHalf * 3, Math.max(v.fitHalf / 400, v.half * factor))
    const k = next / v.half
    v.cx = wx + (v.cx - wx) * k
    v.cy = wy + (v.cy - wy) * k
    v.half = next
    this._applyView()
  }

  resize() {
    const w = this.container.clientWidth || 1
    const h = this.container.clientHeight || 1
    const hadSize = this.width
    this.width = w
    this.height = h
    this.renderer.setSize(w, h, false)
    this.renderer.domElement.style.width = w + 'px'
    this.renderer.domElement.style.height = h + 'px'
    if (!hadSize) this.resetView()
    else {
      const aspect = w / h
      this.view.fitHalf = Math.max(1, 1 / aspect) * 1.12
      this._applyView()
    }
  }

  // ───────────── input ─────────────

  _bind() {
    const el = this.renderer.domElement
    const pointers = new Map()
    let pinch = null

    const local = (e) => {
      const r = el.getBoundingClientRect()
      return [e.clientX - r.left, e.clientY - r.top]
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
          if (pinch) this.zoomBy(pinch / dist, mid[0], mid[1])
          pinch = dist
        } else if (this.dragging) {
          const wpp = this._worldPerPixel()
          this.view.cx -= (x - prev[0]) * wpp
          this.view.cy += (y - prev[1]) * wpp
          this._applyView()
        }
      }
      this.mouse.inside = true
      this.mouse.px = x
      this.mouse.py = y
      if (!this.dragging) this._setHover(this._pick(x, y))
    }
    let downAt = null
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
        // A tap or click without dragging inspects the point under it (touch has no hover).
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
    el.addEventListener('pointermove', this._onMove)
    el.addEventListener('pointerdown', this._onDown)
    el.addEventListener('pointerup', this._onUp)
    el.addEventListener('pointercancel', this._onUp)
    el.addEventListener('pointerleave', this._onLeave)
    el.addEventListener('wheel', this._onWheel, { passive: false })
  }

  _tick = (ts) => {
    this._raf = requestAnimationFrame(this._tick)
    this.timer.update(ts)
    const dt = this.timer.getDelta()
    if (!this.cloud) {
      this.renderer.render(this.scene, this.camera)
      return
    }
    const zoom = this.view.fitHalf / this.view.half
    const dpr = this.renderer.getPixelRatio()
    this.material.uniforms.uSize.value =
      this.basePointSize * (this.pointScale || 1) * Math.min(4, Math.max(0.7, Math.pow(zoom, 0.45))) * dpr
    this._stepPhysics(dt)
    this.renderer.render(this.scene, this.camera)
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
    this._disposeCloud()
    this.material.dispose()
    this.renderer.dispose()
    el.remove()
  }
}
