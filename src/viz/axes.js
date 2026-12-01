// Draws the 2D overlay that explains each layout: axes and gridlines for scatter,
// a graticule for maps, cluster names for groups, value and count axes for the
// distribution, and rank markers for the ranked grid. Text uses the interface
// inks; colour stays with the data.

const INK = '#e8ecf3'
const TRACE = '#8a93a8'
const GRID = 'rgba(232, 236, 243, 0.07)'
const BASE = 'rgba(232, 236, 243, 0.28)'
const FONT = '"IBM Plex Sans", system-ui, sans-serif'

// Ticks fade in and out as the view changes instead of popping. State lives per
// axis id at module level, so it survives the overlay being rebuilt.
const faders = new Map()
const FADE_MS = 220

/** values: the ticks wanted now. Returns [{ v, a }] including ticks still fading out. */
export function fadeTicks(id, values) {
  const now = performance.now()
  let f = faders.get(id)
  if (!f) {
    // A brand-new axis appears at once; only later changes animate.
    f = { last: now, ticks: new Map(values.map((v) => [String(v), { v, a: 1, to: 1 }])) }
    faders.set(id, f)
  }
  const dt = Math.min(100, now - f.last)
  f.last = now
  const wanted = new Set(values.map(String))
  for (const v of values) if (!f.ticks.has(String(v))) f.ticks.set(String(v), { v, a: 0, to: 1 })
  const out = []
  for (const [k, t] of f.ticks) {
    t.to = wanted.has(k) ? 1 : 0
    const step = dt / FADE_MS
    // Move toward the target and stop there; a settled tick must not change.
    if (t.a < t.to) t.a = Math.min(t.to, t.a + step)
    else if (t.a > t.to) t.a = Math.max(t.to, t.a - step)
    if (t.a <= 0 && t.to === 0) f.ticks.delete(k)
    else out.push({ v: t.v, a: t.a })
  }
  return out
}

export function niceTicks(min, max, count = 6) {
  if (!(max > min)) return [min]
  const span = max - min
  const raw = span / Math.max(1, count)
  const mag = 10 ** Math.floor(Math.log10(raw))
  const norm = raw / mag
  const step = (norm >= 7.5 ? 10 : norm >= 3.5 ? 5 : norm >= 1.5 ? 2 : 1) * mag
  const out = []
  for (let v = Math.ceil(min / step) * step; v <= max + step * 1e-9; v += step) out.push(+v.toPrecision(12))
  return out
}

export function formatTick(v) {
  const a = Math.abs(v)
  if (a === 0) return '0'
  if (a >= 1e6) return Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(v)
  if (a < 1e-3) return v.toExponential(1)
  return v.toLocaleString(undefined, { maximumFractionDigits: a < 1 ? 3 : a < 10 ? 2 : a < 1000 ? 1 : 0 })
}

const mercToLat = (m) => ((2 * Math.atan(Math.exp((m * Math.PI) / 180)) - Math.PI / 2) * 180) / Math.PI
const latToMerc = (lat) => (Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) * 180) / Math.PI
const fmtDeg = (v, pos, neg) => `${Math.abs(+v.toFixed(2))}°${v > 0 ? pos : v < 0 ? neg : ''}`

function text(ctx, s, x, y, { color = TRACE, align = 'center', weight = 400, size = 11, baseline = 'alphabetic' } = {}) {
  ctx.font = `${weight} ${size}px ${FONT}`
  ctx.fillStyle = color
  ctx.textAlign = align
  ctx.textBaseline = baseline
  ctx.fillText(s, x, y)
}

function vline(ctx, x, y0, y1, color = GRID) {
  ctx.strokeStyle = color
  ctx.beginPath()
  ctx.moveTo(Math.round(x) + 0.5, y0)
  ctx.lineTo(Math.round(x) + 0.5, y1)
  ctx.stroke()
}
function hline(ctx, y, x0, x1, color = GRID) {
  ctx.strokeStyle = color
  ctx.beginPath()
  ctx.moveTo(x0, Math.round(y) + 0.5)
  ctx.lineTo(x1, Math.round(y) + 0.5)
  ctx.stroke()
}

function drawScatter(ctx, v, points, mapping) {
  const { W, H, insets } = v
  const L = insets.left, R = W - insets.right, T = insets.top, B = H - insets.bottom
  if (R - L < 80 || B - T < 80) return
  const t = points.transform
  const [wx0] = v.toWorld(L, 0)
  const [wx1] = v.toWorld(R, 0)
  const [, wyTop] = v.toWorld(0, T)
  const [, wyBot] = v.toWorld(0, B)
  const dataX = (wx) => wx / t.sx + t.cx
  const dataY = (wy) => wy / t.sy + t.cy
  const worldX = (dx) => (dx - t.cx) * t.sx
  const worldY = (dy) => (dy - t.cy) * t.sy
  ctx.lineWidth = 1

  if (t.mode === 'geo') {
    const lng0 = dataX(wx0), lng1 = dataX(wx1)
    const lat0 = mercToLat(dataY(wyBot)), lat1 = mercToLat(dataY(wyTop))
    const step = (span) => [1, 2, 5, 10, 15, 30, 60, 90].find((s) => span / s <= 7) || 90
    const sx = step(lng1 - lng0)
    const sy = step(lat1 - lat0)
    const lngs = []
    for (let g = Math.ceil(lng0 / sx) * sx; g <= lng1; g += sx) if (g >= -180 && g <= 180) lngs.push(+g.toFixed(6))
    const lats = []
    for (let g = Math.ceil(lat0 / sy) * sy; g <= lat1; g += sy) if (g >= -85 && g <= 85) lats.push(+g.toFixed(6))
    for (const { v: g, a } of fadeTicks('geo-x', lngs)) {
      const [px] = v.toScreen(worldX(g), 0)
      if (px < L - 1 || px > R + 1) continue
      ctx.globalAlpha = v.alpha * a
      vline(ctx, px, T, B)
      text(ctx, fmtDeg(g, 'E', 'W'), px, B + 16)
    }
    for (const { v: g, a } of fadeTicks('geo-y', lats)) {
      const [, py] = v.toScreen(0, worldY(latToMerc(g)))
      if (py < T - 1 || py > B + 1) continue
      ctx.globalAlpha = v.alpha * a
      hline(ctx, py, L, R)
      text(ctx, fmtDeg(g, 'N', 'S'), L - 8, py + 4, { align: 'right' })
    }
    ctx.globalAlpha = v.alpha
    text(ctx, `${mapping.x}`, R, B + 34, { align: 'right', color: INK, weight: 500 })
    text(ctx, `${mapping.y}`, L - 8, T - 12, { align: 'left', color: INK, weight: 500 })
    return
  }

  const xs = niceTicks(dataX(wx0), dataX(wx1), Math.max(2, Math.floor((R - L) / 110)))
  for (const { v: d, a } of fadeTicks('x', xs)) {
    const [px] = v.toScreen(worldX(d), 0)
    if (px < L - 1 || px > R + 1) continue
    ctx.globalAlpha = v.alpha * a
    vline(ctx, px, T, B)
    text(ctx, formatTick(d), px, B + 16)
  }
  const ys = niceTicks(dataY(wyBot), dataY(wyTop), Math.max(2, Math.floor((B - T) / 80)))
  for (const { v: d, a } of fadeTicks('y', ys)) {
    const [, py] = v.toScreen(0, worldY(d))
    if (py < T - 1 || py > B + 1) continue
    ctx.globalAlpha = v.alpha * a
    hline(ctx, py, L, R)
    text(ctx, formatTick(d), L - 8, py + 4, { align: 'right' })
  }
  ctx.globalAlpha = v.alpha
  text(ctx, mapping.x, R, B + 34, { align: 'right', color: INK, weight: 500 })
  text(ctx, mapping.y, L - 8, T - 12, { align: 'left', color: INK, weight: 500 })
}

function drawGroups(ctx, v, layout, focusSlot) {
  // Labels come largest group first; skip any that would collide with one already drawn.
  const placed = []
  const overlaps = (r, p) => r.x0 < p.x1 && r.x1 > p.x0 && r.y0 < p.y1 && r.y1 > p.y0
  // Every cluster's own disc is an obstacle for the other clusters' labels.
  const discs = layout.labels.map((l) => {
    const [x, y] = v.toScreen(l.cx, l.cy)
    const r = Math.abs(v.toScreen(l.cx + l.r, l.cy)[0] - x)
    return { slot: l.slot, x0: x - r, x1: x + r, y0: y - r, y1: y + r }
  })
  for (const l of layout.labels) {
    const hits = (r) => placed.some((p) => overlaps(r, p)) || discs.some((d) => d.slot !== l.slot && overlaps(r, d))
    const [px, py] = v.toScreen(l.x, l.y)
    if (px < -100 || px > v.W + 100 || py < -40 || py > v.H + 40) continue
    ctx.font = `600 12px ${FONT}`
    const half = ctx.measureText(l.text).width / 2
    const full = { x0: px - half - 16, x1: px + half + 4, y0: py + 4, y1: py + 38 }
    const nameOnly = { ...full, y1: py + 22 }
    const withSub = !hits(full)
    if (!withSub && hits(nameOnly)) continue
    placed.push(withSub ? full : nameOnly)
    const dim = focusSlot !== null && focusSlot !== undefined && l.slot !== focusSlot
    ctx.globalAlpha = v.alpha * (dim ? 0.35 : 1)
    if (l.color) {
      ctx.fillStyle = l.color
      ctx.beginPath()
      ctx.arc(px - half - 9, py + 14, 4, 0, Math.PI * 2)
      ctx.fill()
    }
    text(ctx, l.text, px, py + 18, { color: INK, weight: 600, size: 12 })
    if (withSub) text(ctx, `${l.sub} rows`, px, py + 33)
  }
  ctx.globalAlpha = v.alpha
}

function drawDistribution(ctx, v, layout, points, mapping) {
  const a = layout.axis
  const [vMin, vMax] = points.valueRange
  const [bx0, by0] = v.toScreen(a.x0, a.y0)
  const [bx1] = v.toScreen(a.x1, a.y0)
  ctx.lineWidth = 1
  // Count axis: gridlines across the plot.
  const maxCount = Math.max(...a.counts)
  const [, topY] = v.toScreen(0, a.y0 + Math.ceil(maxCount / a.perRow) * a.dot)
  const counts = niceTicks(0, maxCount, Math.max(2, Math.floor((by0 - topY) / 60))).filter((c) => c > 0)
  for (const { v: c, a: fa } of fadeTicks('hist-count', counts)) {
    const [, py] = v.toScreen(0, a.y0 + (c / a.perRow) * a.dot)
    ctx.globalAlpha = v.alpha * fa
    hline(ctx, py, bx0, bx1)
    text(ctx, formatTick(c), bx0 - 8, py + 4, { align: 'right' })
  }
  ctx.globalAlpha = v.alpha
  text(ctx, 'Rows', bx0 - 8, topY - 12, { align: 'left', color: INK, weight: 500 })
  hline(ctx, by0, bx0, bx1, BASE)
  const vals = niceTicks(vMin, vMax, Math.max(2, Math.floor((bx1 - bx0) / 110)))
  for (const { v: d, a: fa } of fadeTicks('hist-value', vals)) {
    const f = (d - vMin) / (vMax - vMin || 1)
    const [px] = v.toScreen(a.x0 + f * (a.x1 - a.x0), a.y0)
    ctx.globalAlpha = v.alpha * fa
    vline(ctx, px, by0, by0 + 5, BASE)
    text(ctx, formatTick(d), px, by0 + 18)
  }
  ctx.globalAlpha = v.alpha
  text(ctx, mapping.value, (bx0 + bx1) / 2, by0 + 38, { color: INK, weight: 500 })
  for (const l of layout.labels) {
    const [px, py] = v.toScreen(l.x, l.y)
    text(ctx, l.text, px, py + 18, { color: INK, weight: 500 })
    text(ctx, `${l.sub} rows`, px, py + 32)
  }
}

function drawRanked(ctx, v, layout, mapping) {
  const a = layout.axis
  const [x0, y0] = v.toScreen(a.x0, a.y0)
  text(ctx, `Ranked by ${mapping.value}, highest first`, x0, y0 - 12, { align: 'left', color: INK, weight: 500 })
  const rowPx = v.toScreen(0, a.y0 - a.dot)[1] - y0
  const every = Math.max(1, Math.ceil(26 / Math.max(rowPx, 0.01)))
  const rowsShown = []
  for (let r = 0; r < a.rows; r += every) rowsShown.push(r)
  for (const { v: r, a: fa } of fadeTicks('rank', rowsShown)) {
    const [, py] = v.toScreen(a.x0, a.y0 - (r + 0.5) * a.dot)
    if (py < 0 || py > v.H) continue
    ctx.globalAlpha = v.alpha * fa
    text(ctx, `#${(r * a.cols + 1).toLocaleString()}`, x0 - 8, py + 4, { align: 'right' })
  }
  ctx.globalAlpha = v.alpha
}

/**
 * Returns a draw(ctx, view) function for a layout. `view` carries W, H, insets,
 * toScreen, toWorld and alpha (for crossfading between layouts).
 */
export function makeOverlay({ layout, points, mapping, showAxes = true, focusSlot = null }) {
  if (!layout) return null
  return (ctx, v) => {
    ctx.globalAlpha = v.alpha
    if (layout.kind === 'groups') drawGroups(ctx, v, layout, focusSlot)
    else if (!showAxes) return
    else if (layout.kind === 'scatter') drawScatter(ctx, v, points, mapping)
    else if (layout.kind === 'distribution') drawDistribution(ctx, v, layout, points, mapping)
    else if (layout.kind === 'ranked') drawRanked(ctx, v, layout, mapping)
    ctx.globalAlpha = 1
  }
}
