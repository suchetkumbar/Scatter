import { toNumber } from './parse.js'

/** Dark-surface categorical slots, in fixed order (validated set; see README). */
export const CATEGORY_COLORS = [
  '#338ced', // blue
  '#e76624', // orange
  '#00a888', // aqua
  '#d28e05', // yellow
  '#e24d8b', // magenta
  '#0aac23', // green
  '#9887ef', // violet
  '#eb6263', // red
]
export const OTHER_COLOR = '#6f6f6f'
export const SINGLE_COLOR = '#519ced'
export const MAX_CATEGORY_SLOTS = CATEGORY_COLORS.length

/** One-hue sequential ramp, dim (low) to bright (high) for a dark surface. */
export const SEQUENTIAL_STOPS = ['#1757ac', '#2370cd', '#338ced', '#6aabf1', '#9dc8f7', '#cce3fd']

const hexToRgb = (hex) => {
  const n = parseInt(hex.slice(1), 16)
  return [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]
}
const srgbToLin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
const linToSrgb = (c) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055)
const SEQ_LIN = SEQUENTIAL_STOPS.map((h) => hexToRgb(h).map(srgbToLin))

/** t in [0,1] → sRGB triple, interpolated in linear light. */
export function sequential(t) {
  const x = Math.min(1, Math.max(0, t)) * (SEQ_LIN.length - 1)
  const i = Math.min(SEQ_LIN.length - 2, Math.floor(x))
  const f = x - i
  const a = SEQ_LIN[i]
  const b = SEQ_LIN[i + 1]
  return [0, 1, 2].map((k) => linToSrgb(a[k] + (b[k] - a[k]) * f))
}
export const sequentialCss = (t) =>
  `rgb(${sequential(t)
    .map((c) => Math.round(c * 255))
    .join(',')})`

export const rgbOf = (hex) => hexToRgb(hex)

/**
 * Turns parsed rows + a column mapping into flat typed arrays for rendering.
 *  - positions: [x0,y0,x1,y1,...], normalised so the cloud spans about [-1, 1]
 *  - values:    value scaled to [0,1], or -1 where the row has no value
 *  - cats:      category slot (0..7), 8 for "Other", -1 for no category
 *  - rowIndex:  the source row for each point (rows without valid X/Y are skipped)
 */
export function buildPoints(rows, mapping) {
  const { mode, x, y, value, category } = mapping
  const n = rows.length
  const xs = new Float64Array(n)
  const ys = new Float64Array(n)
  const keep = new Int32Array(n)
  let count = 0
  for (let i = 0; i < n; i++) {
    const r = rows[i]
    let a = toNumber(r[x])
    let b = toNumber(r[y])
    if (Number.isNaN(a) || Number.isNaN(b)) continue
    if (mode === 'geo') {
      if (b < -90 || b > 90 || a < -180 || a > 180) continue
      // Web-Mercator-style y so maps look familiar; clamp the poles.
      const lat = Math.max(-85, Math.min(85, b)) * (Math.PI / 180)
      b = Math.log(Math.tan(Math.PI / 4 + lat / 2)) * (180 / Math.PI)
    }
    xs[count] = a
    ys[count] = b
    keep[count] = i
    count++
  }

  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity
  for (let i = 0; i < count; i++) {
    if (xs[i] < minX) minX = xs[i]
    if (xs[i] > maxX) maxX = xs[i]
    if (ys[i] < minY) minY = ys[i]
    if (ys[i] > maxY) maxY = ys[i]
  }
  const spanX = maxX - minX || 1
  const spanY = maxY - minY || 1
  const cx = (minX + maxX) / 2
  const cy = (minY + maxY) / 2
  // Geo keeps its true aspect ratio; X/Y scales each axis to fill the frame.
  const sx = mode === 'geo' ? 2 / Math.max(spanX, spanY) : 2 / spanX
  const sy = mode === 'geo' ? 2 / Math.max(spanX, spanY) : 2 / spanY

  const positions = new Float32Array(count * 2)
  const rowIndex = new Int32Array(count)
  for (let i = 0; i < count; i++) {
    positions[i * 2] = (xs[i] - cx) * sx
    positions[i * 2 + 1] = (ys[i] - cy) * sy
    rowIndex[i] = keep[i]
  }

  // Values
  const values = new Float32Array(count).fill(-1)
  let vMin = Infinity, vMax = -Infinity
  if (value) {
    const raw = new Float64Array(count)
    for (let i = 0; i < count; i++) {
      const v = toNumber(rows[rowIndex[i]][value])
      raw[i] = v
      if (!Number.isNaN(v)) {
        if (v < vMin) vMin = v
        if (v > vMax) vMax = v
      }
    }
    const span = vMax - vMin || 1
    for (let i = 0; i < count; i++) if (!Number.isNaN(raw[i])) values[i] = (raw[i] - vMin) / span
  }

  // Categories: the 8 most common get colour slots, the rest fold into "Other".
  const cats = new Int8Array(count).fill(-1)
  let categories = []
  if (category) {
    const counts = new Map()
    for (let i = 0; i < count; i++) {
      const c = rows[rowIndex[i]][category]
      const k = c === null || c === undefined || c === '' ? '(blank)' : String(c)
      counts.set(k, (counts.get(k) || 0) + 1)
    }
    const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    const top = sorted.slice(0, MAX_CATEGORY_SLOTS)
    const rest = sorted.slice(MAX_CATEGORY_SLOTS)
    const slot = new Map(top.map(([k], i) => [k, i]))
    categories = top.map(([name, n], i) => ({ name, count: n, slot: i, color: CATEGORY_COLORS[i] }))
    if (rest.length) {
      categories.push({
        name: `Other (${rest.length})`,
        count: rest.reduce((s, [, n]) => s + n, 0),
        slot: MAX_CATEGORY_SLOTS,
        color: OTHER_COLOR,
        members: rest.map(([k]) => k),
      })
    }
    for (let i = 0; i < count; i++) {
      const c = rows[rowIndex[i]][category]
      const k = c === null || c === undefined || c === '' ? '(blank)' : String(c)
      cats[i] = slot.has(k) ? slot.get(k) : MAX_CATEGORY_SLOTS
    }
  }

  return {
    count,
    skipped: n - count,
    positions,
    rowIndex,
    values,
    valueRange: value && vMin <= vMax ? [vMin, vMax] : null,
    cats,
    categories,
    aspect: mode === 'geo' ? spanX / spanY : 1,
    // world (normalised) → data: x = wx / sx + cx, y = wy / sy + cy (y is Mercator for geo)
    transform: { mode, cx, cy, sx, sy },
  }
}

/** Per-point RGB for a colour mode: 'category' | 'value' | 'single'. */
export function colorArray(points, mode) {
  const out = new Float32Array(points.count * 3)
  const catRgb = [...CATEGORY_COLORS, OTHER_COLOR].map(rgbOf)
  const other = rgbOf(OTHER_COLOR)
  const single = rgbOf(SINGLE_COLOR)
  // Pre-sample the ramp so 100k points do not each run pow().
  const LUT = 256
  const lut = new Float32Array(LUT * 3)
  for (let i = 0; i < LUT; i++) lut.set(sequential(i / (LUT - 1)), i * 3)
  for (let i = 0; i < points.count; i++) {
    let c = single
    if (mode === 'category' && points.cats[i] >= 0) c = catRgb[points.cats[i]]
    else if (mode === 'category') c = other
    else if (mode === 'value') {
      const v = points.values[i]
      if (v < 0) c = other
      else {
        const j = Math.round(v * (LUT - 1)) * 3
        out[i * 3] = lut[j]
        out[i * 3 + 1] = lut[j + 1]
        out[i * 3 + 2] = lut[j + 2]
        continue
      }
    }
    out[i * 3] = c[0]
    out[i * 3 + 1] = c[1]
    out[i * 3 + 2] = c[2]
  }
  return out
}

export function formatNumber(v) {
  if (v === null || v === undefined || Number.isNaN(v)) return '—'
  const a = Math.abs(v)
  if (a !== 0 && (a >= 1e6 || a < 1e-3)) return v.toExponential(2)
  return v.toLocaleString(undefined, { maximumFractionDigits: a < 10 ? 3 : a < 1000 ? 1 : 0 })
}
