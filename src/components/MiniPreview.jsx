import { useEffect, useMemo, useRef } from 'react'
import { buildPoints, colorArray } from '../lib/points.js'

const MAX_PREVIEW = 6000

/** A fast 2D-canvas preview of the current mapping, used while the user picks columns. */
export default function MiniPreview({ rows, mapping, colorMode }) {
  const canvas = useRef(null)

  const sample = useMemo(() => {
    if (rows.length <= MAX_PREVIEW) return rows
    const step = rows.length / MAX_PREVIEW
    const out = []
    for (let i = 0; i < MAX_PREVIEW; i++) out.push(rows[Math.floor(i * step)])
    return out
  }, [rows])

  const points = useMemo(() => {
    if (!mapping.x || !mapping.y) return null
    return buildPoints(sample, mapping)
  }, [sample, mapping])

  useEffect(() => {
    const el = canvas.current
    if (!el) return
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    const w = el.clientWidth
    const h = el.clientHeight
    el.width = w * dpr
    el.height = h * dpr
    const ctx = el.getContext('2d')
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, w, h)
    if (!points || !points.count) return
    const colors = colorArray(points, colorMode)
    const pad = 14
    const s = (Math.min(w, h) - pad * 2) / 2
    const sx = mapping.mode === 'geo' ? s : (w - pad * 2) / 2
    const sy = mapping.mode === 'geo' ? s : (h - pad * 2) / 2
    const r = points.count > 3000 ? 1.1 : 1.6
    ctx.globalAlpha = 0.85
    for (let i = 0; i < points.count; i++) {
      const x = w / 2 + points.positions[i * 2] * sx
      const y = h / 2 - points.positions[i * 2 + 1] * sy
      ctx.fillStyle = `rgb(${(colors[i * 3] * 255) | 0},${(colors[i * 3 + 1] * 255) | 0},${(colors[i * 3 + 2] * 255) | 0})`
      ctx.fillRect(x - r, y - r, r * 2, r * 2)
    }
  }, [points, colorMode, mapping.mode])

  const skipped = points?.skipped ?? 0
  return (
    <div className="mini-preview">
      <canvas ref={canvas} />
      {!points && <div className="mini-empty">Pick X and Y to see a preview</div>}
      {points && points.count === 0 && (
        <div className="mini-empty">No rows have numeric values in both of these columns</div>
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
