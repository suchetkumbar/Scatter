// A small, fixed-size sketch of a dataset (≈400 points) stored with its row so
// the dashboard can draw a thumbnail without downloading the file.
import { buildPoints, CATEGORY_COLORS, OTHER_COLOR, SINGLE_COLOR, sequentialCss } from './points.js'

export const PREVIEW_POINTS = 400

/** { v: 1, mode, geo, p: [x, y, c, x, y, c, ...] } with x/y in [-1, 1] and c a colour code. */
export function makePreview(rows, mapping) {
  const pts = buildPoints(rows, mapping)
  const mode = pts.categories.length ? 'category' : pts.valueRange ? 'value' : 'single'
  const n = Math.min(PREVIEW_POINTS, pts.count)
  const p = []
  for (let k = 0; k < n; k++) {
    const i = Math.floor((k * pts.count) / n)
    const c =
      mode === 'category' ? pts.cats[i] : mode === 'value' ? (pts.values[i] < 0 ? -1 : Math.round(pts.values[i] * 9)) : 0
    p.push(+pts.positions[i * 2].toFixed(3), +pts.positions[i * 2 + 1].toFixed(3), c)
  }
  return { v: 1, mode, geo: mapping.mode === 'geo', p }
}

export function previewColor(mode, c) {
  if (mode === 'category') return c >= 0 && c < CATEGORY_COLORS.length ? CATEGORY_COLORS[c] : OTHER_COLOR
  if (mode === 'value') return c < 0 ? OTHER_COLOR : sequentialCss(c / 9)
  return SINGLE_COLOR
}
