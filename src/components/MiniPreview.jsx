import { useEffect, useMemo, useRef, useState } from 'react'
import { buildPoints, colorArray } from '../lib/points.js'

const MAX_PREVIEW = 6000
const MORPH_MS = 750

const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2)

/**
 * A 2D-canvas preview of the current mapping. When a column changes, every
 * sampled row glides from its old position to its new one, so the effect of
 * the choice is visible; rows that drop out fade away, new ones fade in.
 */
export default function MiniPreview({ rows, mapping, colorMode }) {
  const canvas = useRef(null)
  const state = useRef(null) // { from, to, delay }: per sampled row x, y, r, g, b, a
  const anim = useRef(null)
  const [size, setSize] = useState({ w: 0, h: 0 })

  const sample = useMemo(() => {
    if (rows.length <= MAX_PREVIEW) return rows
    const step = rows.length / MAX_PREVIEW
    const out = []
    for (let i = 0; i < MAX_PREVIEW; i++) out.push(rows[Math.floor(i * step)])
    return out
  }, [rows])

  const points = useMemo(() => (mapping.x && mapping.y ? buildPoints(sample, mapping) : null), [sample, mapping])

  useEffect(() => {
    const el = canvas.current
    if (!el) return
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // New target positions whenever the mapping, colours or size change.
  useEffect(() => {
    const el = canvas.current
    if (!el || !size.w) return
    const n = sample.length
    const { w, h } = size
    const to = { x: new Float32Array(n), y: new Float32Array(n), r: new Float32Array(n), g: new Float32Array(n), b: new Float32Array(n), a: new Float32Array(n) }
    if (points && points.count) {
      const colors = colorArray(points, colorMode)
      const pad = 14
      const s = (Math.min(w, h) - pad * 2) / 2
      const sx = mapping.mode === 'geo' ? s : (w - pad * 2) / 2
      const sy = mapping.mode === 'geo' ? s : (h - pad * 2) / 2
      for (let k = 0; k < points.count; k++) {
        const i = points.rowIndex[k]
        to.x[i] = w / 2 + points.positions[k * 2] * sx
        to.y[i] = h / 2 - points.positions[k * 2 + 1] * sy
        to.r[i] = colors[k * 3]
        to.g[i] = colors[k * 3 + 1]
        to.b[i] = colors[k * 3 + 2]
        to.a[i] = 1
      }
    }
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    const prev = state.current && state.current.to.x.length === n ? current(state.current, anim.current) : null
    if (!prev || reduced) {
      state.current = { from: to, to }
      anim.current = null
      draw(el, to, size)
      return
    }
    // Rows appearing for the first time start where they will end, invisible.
    for (let i = 0; i < n; i++) {
      if (prev.a[i] === 0 && to.a[i] > 0) {
        prev.x[i] = to.x[i]
        prev.y[i] = to.y[i]
        prev.r[i] = to.r[i]
        prev.g[i] = to.g[i]
        prev.b[i] = to.b[i]
      }
      if (to.a[i] === 0) {
        to.x[i] = prev.x[i]
        to.y[i] = prev.y[i]
        to.r[i] = prev.r[i]
        to.g[i] = prev.g[i]
        to.b[i] = prev.b[i]
      }
    }
    const delay = new Float32Array(n)
    for (let i = 0; i < n; i++) delay[i] = Math.min(1, Math.max(0, to.x[i] / Math.max(1, w))) * 0.35
    state.current = { from: prev, to, delay }
    anim.current = { start: performance.now() }
    let raf
    const step = () => {
      const now = current(state.current, anim.current)
      draw(el, now, size)
      if (performance.now() - anim.current.start < MORPH_MS) raf = requestAnimationFrame(step)
      else anim.current = null
    }
    raf = requestAnimationFrame(step)
    return () => cancelAnimationFrame(raf)
  }, [points, colorMode, size, sample.length, mapping.mode])

  const skipped = points?.skipped ?? 0
  return (
    <div className="mini-preview">
      <canvas ref={canvas} />
      {!points && <div className="mini-empty">Pick X and Y to see a preview</div>}
      {points && points.count === 0 && (
        <div className="mini-empty">No rows have numbers in both of these columns</div>
      )}
      {points && points.count > 0 && (
        <div className="mini-caption">
          Showing {points.count.toLocaleString()} {rows.length > MAX_PREVIEW ? 'sampled ' : ''}rows.
          {skipped > 0 && ` ${skipped.toLocaleString()} rows skipped because X or Y isn’t a number.`}
        </div>
      )}
    </div>
  )
}

/** The positions/colours on screen right now, given an in-flight animation. */
function current(st, a) {
  if (!st.delay || !a) return clone(st.to)
  const t = Math.min(1, (performance.now() - a.start) / MORPH_MS)
  const { from, to, delay } = st
  const n = to.x.length
  const out = { x: new Float32Array(n), y: new Float32Array(n), r: new Float32Array(n), g: new Float32Array(n), b: new Float32Array(n), a: new Float32Array(n) }
  for (let i = 0; i < n; i++) {
    const e = easeInOut(Math.min(1, Math.max(0, (t - delay[i]) / (1 - 0.35))))
    out.x[i] = from.x[i] + (to.x[i] - from.x[i]) * e
    out.y[i] = from.y[i] + (to.y[i] - from.y[i]) * e
    out.r[i] = from.r[i] + (to.r[i] - from.r[i]) * e
    out.g[i] = from.g[i] + (to.g[i] - from.g[i]) * e
    out.b[i] = from.b[i] + (to.b[i] - from.b[i]) * e
    out.a[i] = from.a[i] + (to.a[i] - from.a[i]) * e
  }
  return out
}

function clone(s) {
  return { x: s.x.slice(), y: s.y.slice(), r: s.r.slice(), g: s.g.slice(), b: s.b.slice(), a: s.a.slice() }
}

function draw(el, s, { w, h }) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2)
  if (el.width !== Math.round(w * dpr)) {
    el.width = Math.round(w * dpr)
    el.height = Math.round(h * dpr)
  }
  const ctx = el.getContext('2d')
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, w, h)
  const n = s.x.length
  const r = n > 3000 ? 1.1 : 1.6
  for (let i = 0; i < n; i++) {
    if (s.a[i] < 0.02) continue
    ctx.globalAlpha = 0.85 * s.a[i]
    ctx.fillStyle = `rgb(${(s.r[i] * 255) | 0},${(s.g[i] * 255) | 0},${(s.b[i] * 255) | 0})`
    ctx.fillRect(s.x[i] - r, s.y[i] - r, r * 2, r * 2)
  }
  ctx.globalAlpha = 1
}
