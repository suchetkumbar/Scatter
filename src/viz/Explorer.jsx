import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import ParticleCloud from './ParticleCloud.jsx'
import {
  buildPoints,
  colorArray,
  formatNumber,
  SEQUENTIAL_STOPS,
  MAX_CATEGORY_SLOTS,
} from '../lib/points.js'

const ALL_ON = () => new Array(MAX_CATEGORY_SLOTS + 1).fill(true)

/** Full-screen interactive viewer: the cloud plus its controls, legend and tooltip. */
export default function Explorer({ rows, mapping, title, meta, actions, compact = false }) {
  const cloud = useRef(null)
  const points = useMemo(() => buildPoints(rows, mapping), [rows, mapping])

  const modes = useMemo(() => {
    const m = []
    if (points.categories.length) m.push(['category', 'Category'])
    if (points.valueRange) m.push(['value', 'Value'])
    m.push(['single', 'Single'])
    return m
  }, [points])
  const [colorMode, setColorMode] = useState(modes[0][0])
  useEffect(() => setColorMode(modes[0][0]), [modes])

  const [range, setRange] = useState([0, 1])
  const [catMask, setCatMask] = useState(ALL_ON)
  const [pointScale, setPointScale] = useState(1)
  const [repel, setRepel] = useState(() => !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)
  const [hover, setHover] = useState(null)
  useEffect(() => {
    setRange([0, 1])
    setCatMask(ALL_ON())
    setHover(null)
  }, [points])

  const colors = useMemo(() => colorArray(points, colorMode), [points, colorMode])
  const filter = useMemo(() => ({ range, catMask }), [range, catMask])

  const visibleCount = useMemo(() => {
    let n = 0
    const [lo, hi] = range
    for (let i = 0; i < points.count; i++) {
      const v = points.values[i]
      if (v >= 0 && (v < lo - 1e-6 || v > hi + 1e-6)) continue
      const c = points.cats[i]
      if (c >= 0 && !catMask[c]) continue
      n++
    }
    return n
  }, [points, range, catMask])

  const onHover = useCallback((h) => setHover(h), [])

  useEffect(() => {
    const onKey = (e) => {
      if (e.target.closest('input, textarea, select, [contenteditable]')) return
      if (e.key === '+' || e.key === '=') cloud.current?.zoomIn()
      else if (e.key === '-' || e.key === '_') cloud.current?.zoomOut()
      else if (e.key === '0') cloud.current?.reset()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const toggleCat = (slot, solo) =>
    setCatMask((m) => {
      if (solo) {
        const onlyThis = m.every((v, i) => (i === slot ? v : !v))
        return onlyThis ? ALL_ON() : m.map((_, i) => i === slot)
      }
      const next = [...m]
      next[slot] = !next[slot]
      return next
    })

  const row = hover ? rows[points.rowIndex[hover.index]] : null
  const vr = points.valueRange
  const valAt = (t) => (vr ? vr[0] + t * (vr[1] - vr[0]) : t)

  return (
    <div className={`explorer ${compact ? 'compact' : ''}`}>
      <ParticleCloud
        ref={cloud}
        className="explorer-canvas"
        points={points}
        colors={colors}
        filter={filter}
        pointScale={pointScale}
        repel={repel}
        onHover={onHover}
      />

      {!compact && (
        <header className="explorer-top">
          <div className="explorer-title">
            <h1>{title}</h1>
            <p className="muted">
              {visibleCount.toLocaleString()} of {points.count.toLocaleString()} points shown
              {points.skipped > 0 && ` · ${points.skipped.toLocaleString()} rows without valid coordinates`}
              {meta && <> · {meta}</>}
            </p>
          </div>
          <div className="explorer-actions">{actions}</div>
        </header>
      )}

      {!compact && (
        <aside className="panel explorer-panel" aria-label="View controls">
          {modes.length > 1 && (
            <section>
              <h3>Colour by</h3>
              <div className="segmented" role="radiogroup">
                {modes.map(([k, label]) => (
                  <button
                    key={k}
                    role="radio"
                    aria-checked={colorMode === k}
                    className={colorMode === k ? 'on' : ''}
                    onClick={() => setColorMode(k)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </section>
          )}

          {vr && (
            <section>
              <h3>
                {mapping.value} <span className="muted">range</span>
              </h3>
              {colorMode === 'value' && (
                <div
                  className="ramp"
                  style={{ background: `linear-gradient(90deg, ${SEQUENTIAL_STOPS.join(',')})` }}
                  aria-hidden
                />
              )}
              <RangeSlider value={range} onChange={setRange} />
              <div className="range-labels mono">
                <span>{formatNumber(valAt(range[0]))}</span>
                <span>{formatNumber(valAt(range[1]))}</span>
              </div>
              {(range[0] > 0 || range[1] < 1) && (
                <button className="link-btn" onClick={() => setRange([0, 1])}>
                  Reset range
                </button>
              )}
            </section>
          )}

          {points.categories.length > 0 && (
            <section>
              <h3 className="row-between">
                <span>{mapping.category}</span>
                {catMask.some((v) => !v) && (
                  <button className="link-btn" onClick={() => setCatMask(ALL_ON())}>
                    Show all
                  </button>
                )}
              </h3>
              <ul className="legend">
                {points.categories.map((c) => (
                  <li key={c.slot}>
                    <button
                      className={catMask[c.slot] ? '' : 'off'}
                      aria-pressed={catMask[c.slot]}
                      onClick={(e) => toggleCat(c.slot, e.altKey || e.metaKey)}
                      onDoubleClick={() => toggleCat(c.slot, true)}
                      title={c.members ? c.members.slice(0, 30).join(', ') : 'Click to toggle · double-click to show only this'}
                    >
                      <span
                        className="swatch"
                        style={{ background: colorMode === 'category' ? c.color : 'transparent', borderColor: c.color }}
                      />
                      <span className="legend-name">{c.name}</span>
                      <span className="legend-count mono">{c.count.toLocaleString()}</span>
                    </button>
                  </li>
                ))}
              </ul>
              <p className="hint">Click to toggle · double-click to show only one</p>
            </section>
          )}

          <section>
            <h3>Display</h3>
            <label className="slider-row">
              <span>Point size</span>
              <input
                type="range"
                min="0.4"
                max="3"
                step="0.05"
                value={pointScale}
                onChange={(e) => setPointScale(+e.target.value)}
              />
            </label>
            <label className="check-row">
              <input type="checkbox" checked={repel} onChange={(e) => setRepel(e.target.checked)} />
              <span>Cursor pushes points</span>
            </label>
          </section>
        </aside>
      )}

      {!compact && (
        <div className="zoom-controls" role="group" aria-label="Zoom">
          <button onClick={() => cloud.current?.zoomIn()} aria-label="Zoom in" title="Zoom in (+)">
            +
          </button>
          <button onClick={() => cloud.current?.zoomOut()} aria-label="Zoom out" title="Zoom out (−)">
            −
          </button>
          <button onClick={() => cloud.current?.reset()} aria-label="Reset view" title="Reset view (0)">
            ⤢
          </button>
        </div>
      )}

      {!compact && <p className="explorer-help muted">Scroll to zoom · drag to pan · hover a point for details</p>}

      {row && <Tooltip row={row} mapping={mapping} x={hover.x} y={hover.y} />}
    </div>
  )
}

function RangeSlider({ value, onChange }) {
  const [lo, hi] = value
  return (
    <div className="dual-range">
      <div className="dual-track" />
      <div className="dual-fill" style={{ left: `${lo * 100}%`, right: `${(1 - hi) * 100}%` }} />
      <input
        type="range"
        min="0"
        max="1"
        step="0.001"
        value={lo}
        aria-label="Minimum value"
        onChange={(e) => onChange([Math.min(+e.target.value, hi), hi])}
      />
      <input
        type="range"
        min="0"
        max="1"
        step="0.001"
        value={hi}
        aria-label="Maximum value"
        onChange={(e) => onChange([lo, Math.max(+e.target.value, lo)])}
      />
    </div>
  )
}

function Tooltip({ row, mapping, x, y }) {
  const ref = useRef(null)
  const [pos, setPos] = useState({ left: x + 16, top: y + 16 })

  useEffect(() => {
    const el = ref.current
    if (!el) return
    const parent = el.parentElement.getBoundingClientRect()
    const w = el.offsetWidth
    const h = el.offsetHeight
    let left = x + 16
    let top = y + 16
    if (left + w > parent.width - 8) left = x - w - 16
    if (top + h > parent.height - 8) top = Math.max(8, y - h - 16)
    setPos({ left: Math.max(8, left), top })
  }, [x, y, row])

  const title = mapping.label ? row[mapping.label] : null
  const priority = [mapping.category, mapping.value, mapping.x, mapping.y].filter(Boolean)
  const keys = [...new Set([...priority, ...Object.keys(row)])].filter((k) => k !== mapping.label)
  const shown = keys.slice(0, 14)

  return (
    <div ref={ref} className="tooltip" style={pos} role="tooltip">
      {title !== null && title !== undefined && title !== '' && <div className="tooltip-title">{String(title)}</div>}
      <dl>
        {shown.map((k) => (
          <div key={k} className={priority.includes(k) ? 'key-field' : ''}>
            <dt>{k}</dt>
            <dd className={typeof row[k] === 'number' ? 'mono' : ''}>
              {row[k] === null || row[k] === undefined || row[k] === ''
                ? '—'
                : typeof row[k] === 'number'
                  ? formatNumber(row[k])
                  : String(row[k])}
            </dd>
          </div>
        ))}
      </dl>
      {keys.length > shown.length && <div className="tooltip-more">+{keys.length - shown.length} more fields</div>}
    </div>
  )
}

