// Arrangements of the same points. Every layout returns, for each point, a target
// position and a stagger delay (0..1), so the renderer can morph between layouts
// while each point keeps its identity.
//
//   scatter       the mapped X/Y (or lat/lng) positions
//   groups        one sunflower cluster per category, area proportional to its count
//   distribution  a dot histogram of the value column, stacked by category
//   ranked        a reading-order grid sorted by value, highest first
//
// All functions are pure and work on the typed arrays from buildPoints().

export const LAYOUTS = [
  { id: 'scatter', label: 'Scatter', needs: null },
  { id: 'groups', label: 'Groups', needs: 'category' },
  { id: 'distribution', label: 'Distribution', needs: 'value' },
  { id: 'ranked', label: 'Ranked', needs: 'value' },
]

export function availableLayouts(points) {
  return LAYOUTS.map((l) => ({
    ...l,
    enabled:
      l.needs === null ||
      (l.needs === 'category' && points.categories.length > 0) ||
      (l.needs === 'value' && points.valueRange !== null),
    reason:
      l.needs === 'category' ? 'Needs a category column' : l.needs === 'value' ? 'Needs a value column' : null,
  }))
}

const GOLDEN = Math.PI * (3 - Math.sqrt(5))

function boundsOf(pos, n) {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity
  for (let i = 0; i < n; i++) {
    const x = pos[i * 2], y = pos[i * 2 + 1]
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (y < minY) minY = y
    if (y > maxY) maxY = y
  }
  if (!n) return { minX: -1, maxX: 1, minY: -1, maxY: 1 }
  return { minX, maxX, minY, maxY }
}

/** Indices 0..n-1 sorted by value, highest first; points without a value go last. */
function byValueDesc(values, idx) {
  return idx.sort((a, b) => {
    const va = values[a], vb = values[b]
    if (va < 0 && vb < 0) return a - b
    if (va < 0) return 1
    if (vb < 0) return -1
    return vb - va || a - b
  })
}

function scatter(p) {
  const target = Float32Array.from(p.positions)
  const delay = new Float32Array(p.count)
  for (let i = 0; i < p.count; i++) delay[i] = (target[i * 2] + 1) / 2 // sweep left to right
  return { kind: 'scatter', target, delay, bounds: boundsOf(target, p.count), labels: [], axis: { type: 'scatter' } }
}

function groups(p) {
  const n = p.count
  const slots = p.categories.map((c) => c.slot)
  const members = new Map(slots.map((s) => [s, []]))
  for (let i = 0; i < n; i++) members.get(p.cats[i])?.push(i)
  const groupsList = p.categories
    .map((c) => ({ ...c, idx: byValueDesc(p.values, members.get(c.slot) || []) }))
    .filter((g) => g.idx.length)

  // Sunflower (Vogel) spiral: equal area per dot, so a cluster's area reads as its count.
  const s = 1
  const radius = (k) => s * Math.sqrt(k + 0.5)
  for (const g of groupsList) g.R = radius(g.idx.length) + s

  // Shelf-pack clusters into rows (largest first), aiming for a wide frame.
  const maxR = Math.max(...groupsList.map((g) => g.R))
  const gap = Math.max(maxR * 0.25, 4 * s)
  const labelSpace = Math.max(maxR * 0.5, 6 * s)
  const totalArea = groupsList.reduce((a, g) => a + (2 * g.R + gap) ** 2, 0)
  const rowLimit = Math.max(2 * maxR, Math.sqrt(totalArea * 1.8))
  const rows = []
  let row = { items: [], width: 0, height: 0 }
  for (const g of groupsList) {
    const w = 2 * g.R
    if (row.items.length && row.width + gap + w > rowLimit) {
      rows.push(row)
      row = { items: [], width: 0, height: 0 }
    }
    row.width += (row.items.length ? gap : 0) + w
    row.height = Math.max(row.height, 2 * g.R)
    row.items.push(g)
  }
  if (row.items.length) rows.push(row)

  const target = new Float32Array(n * 2)
  const delay = new Float32Array(n)
  const labels = []
  let y = 0
  let order = 0
  const G = groupsList.length
  for (const r of rows) {
    let x = -r.width / 2
    const cy = y - r.height / 2
    for (const g of r.items) {
      const cx = x + g.R
      g.idx.forEach((i, k) => {
        const rad = radius(k)
        const th = k * GOLDEN
        target[i * 2] = cx + rad * Math.cos(th)
        target[i * 2 + 1] = cy + rad * Math.sin(th)
        delay[i] = (order + (k / g.idx.length) * 0.6) / Math.max(1, G)
      })
      labels.push({
        x: cx,
        y: cy - g.R,
        cx,
        cy,
        r: g.R,
        text: g.name,
        sub: g.idx.length.toLocaleString(),
        color: g.color,
        slot: g.slot,
      })
      x += 2 * g.R + gap
      order++
    }
    y -= r.height + labelSpace
  }
  return normalise({ kind: 'groups', target, delay, labels, axis: { type: 'groups' } }, n)
}

function distribution(p) {
  const n = p.count
  const withValue = []
  const without = []
  for (let i = 0; i < n; i++) (p.values[i] >= 0 ? withValue : without).push(i)
  const m = withValue.length
  const B = Math.max(10, Math.min(48, Math.round(Math.sqrt(m) / 1.5)))
  const bins = Array.from({ length: B }, () => [])
  for (const i of withValue) bins[Math.min(B - 1, Math.floor(p.values[i] * B))].push(i)
  // Stack each column by category (so colour bands show composition), then by value.
  for (const b of bins) b.sort((a, c) => p.cats[a] - p.cats[c] || p.values[a] - p.values[c] || a - c)

  const W = 3.2
  const H = 2
  const bw = W / B
  const maxCount = Math.max(1, ...bins.map((b) => b.length), without.length ? Math.ceil(without.length / 2) : 0)
  let d = Math.sqrt((bw * 0.86 * H) / maxCount)
  let k = Math.max(1, Math.floor((bw * 0.86) / d))
  d = Math.min((bw * 0.86) / k, H / Math.ceil(maxCount / k))
  k = Math.max(1, Math.floor((bw * 0.86) / d + 1e-9))

  const target = new Float32Array(n * 2)
  const delay = new Float32Array(n)
  const x0 = -W / 2
  const y0 = -H / 2
  bins.forEach((b, bi) => {
    const left = x0 + bi * bw + (bw - k * d) / 2
    b.forEach((i, j) => {
      target[i * 2] = left + ((j % k) + 0.5) * d
      target[i * 2 + 1] = y0 + (Math.floor(j / k) + 0.5) * d
      delay[i] = (bi + (j / Math.max(1, b.length)) * 0.5) / B
    })
  })
  // Rows without a value sit in their own pile to the right, labelled.
  const labels = []
  if (without.length) {
    const k2 = Math.max(1, k * 2)
    const left = x0 + W + bw * 1.5
    without.forEach((i, j) => {
      target[i * 2] = left + ((j % k2) + 0.5) * d
      target[i * 2 + 1] = y0 + (Math.floor(j / k2) + 0.5) * d
      delay[i] = 1
    })
    labels.push({ x: left + (k2 * d) / 2, y: y0, text: 'No value', sub: without.length.toLocaleString() })
  }
  return {
    kind: 'distribution',
    target,
    delay,
    labels,
    // Frame the tallest column, not the full nominal height.
    bounds: {
      minX: x0,
      maxX: without.length ? x0 + W + bw * 1.5 + k * 2 * d : x0 + W,
      minY: y0,
      maxY: y0 + Math.max(d, Math.ceil(maxCount / k) * d),
    },
    axis: { type: 'distribution', x0, x1: x0 + W, y0, bins: B, perRow: k, dot: d, counts: bins.map((b) => b.length) },
  }
}

function ranked(p) {
  const n = p.count
  const order = byValueDesc(p.values, Array.from({ length: n }, (_, i) => i))
  const cols = Math.max(1, Math.ceil(Math.sqrt(n * 1.7)))
  const rows = Math.ceil(n / cols)
  const d = 2 / Math.max(rows, cols / 1.7)
  const x0 = (-cols * d) / 2
  const y0 = (rows * d) / 2
  const target = new Float32Array(n * 2)
  const delay = new Float32Array(n)
  order.forEach((i, r) => {
    target[i * 2] = x0 + ((r % cols) + 0.5) * d
    target[i * 2 + 1] = y0 - (Math.floor(r / cols) + 0.5) * d
    delay[i] = r / Math.max(1, n)
  })
  return {
    kind: 'ranked',
    target,
    delay,
    labels: [],
    bounds: { minX: x0, maxX: x0 + cols * d, minY: y0 - rows * d, maxY: y0 },
    axis: { type: 'ranked', x0, y0, cols, rows, dot: d, count: n, first: order[0], last: order[n - 1] },
  }
}

/** Scale and centre a layout so its taller side spans [-1, 1]. Labels move with it. */
function normalise(L, n) {
  const b = boundsOf(L.target, n)
  for (const l of L.labels) {
    b.minY = Math.min(b.minY, l.y)
  }
  const cx = (b.minX + b.maxX) / 2
  const cy = (b.minY + b.maxY) / 2
  const k = 2 / Math.max(b.maxY - b.minY, (b.maxX - b.minX) / 1.7, 1e-9)
  for (let i = 0; i < n; i++) {
    L.target[i * 2] = (L.target[i * 2] - cx) * k
    L.target[i * 2 + 1] = (L.target[i * 2 + 1] - cy) * k
  }
  for (const l of L.labels) {
    l.x = (l.x - cx) * k
    l.y = (l.y - cy) * k
    if (l.r !== undefined) {
      l.cx = (l.cx - cx) * k
      l.cy = (l.cy - cy) * k
      l.r *= k
    }
  }
  L.bounds = { minX: (b.minX - cx) * k, maxX: (b.maxX - cx) * k, minY: (b.minY - cy) * k, maxY: (b.maxY - cy) * k }
  return L
}

export function computeLayout(kind, points) {
  switch (kind) {
    case 'groups':
      return points.categories.length ? groups(points) : scatter(points)
    case 'distribution':
      return points.valueRange ? distribution(points) : scatter(points)
    case 'ranked':
      return points.valueRange ? ranked(points) : scatter(points)
    default:
      return scatter(points)
  }
}
