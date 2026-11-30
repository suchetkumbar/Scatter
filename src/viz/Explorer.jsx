import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import ParticleCloud from './ParticleCloud.jsx'
import { requestLayout } from './layoutClient.js'
import { makeOverlay } from './axes.js'
import ReplayBar from './ReplayBar.jsx'
import { profileColumns } from '../lib/parse.js'
import { sequenceColumns } from '../lib/sequence.js'
import { availableLayouts, computeLayout } from '../lib/layouts.js'
import { buildPoints, colorArray, formatNumber, SEQUENTIAL_STOPS, MAX_CATEGORY_SLOTS } from '../lib/points.js'

const ALL_ON = () => new Array(MAX_CATEGORY_SLOTS + 1).fill(true)

function useReducedMotion() {
  const query = '(prefers-reduced-motion: reduce)'
  const [reduced, setReduced] = useState(() => window.matchMedia?.(query).matches ?? false)
  useEffect(() => {
    const m = window.matchMedia?.(query)
    if (!m) return
    const on = () => setReduced(m.matches)
    m.addEventListener('change', on)
    return () => m.removeEventListener('change', on)
  }, [])
  return reduced
}

/** Screen space the cloud should avoid: header, side panel, layout bar. */
function useInsets(compact) {
  const calc = useCallback(() => {
    if (compact) return { top: 76, right: 36, bottom: 64, left: 36 }
    const w = window.innerWidth
    const h = window.innerHeight
    if (w <= 640) return { top: 120, right: 16, bottom: Math.round(h * 0.42) + 76, left: 48 }
    return { top: 92, right: 316, bottom: 112, left: 76 }
  }, [compact])
  const [insets, setInsets] = useState(calc)
  useEffect(() => {
    let t
    const on = () => {
      clearTimeout(t)
      t = setTimeout(() => setInsets(calc()), 120)
    }
    window.addEventListener('resize', on)
    return () => {
      clearTimeout(t)
      window.removeEventListener('resize', on)
    }
  }, [calc])
  return insets
}

/**
 * The viewer: the particle cloud plus its controls. `compact` hides all chrome
 * (used on the landing page); `layout` / `onLayoutChange` make the layout controlled.
 */
export default function Explorer({
  rows,
  mapping,
  title,
  meta,
  actions,
  compact = false,
  layout: layoutProp,
  onLayoutChange,
  quality = 'auto',
}) {
  const cloud = useRef(null)
  const reduced = useReducedMotion()
  const insets = useInsets(compact)
  const points = useMemo(() => buildPoints(rows, mapping), [rows, mapping])
  const layouts = useMemo(() => availableLayouts(points), [points])
  const sequences = useMemo(() => (compact ? [] : sequenceColumns(rows, profileColumns(rows))), [rows, compact])
  const [replaying, setReplaying] = useState(false)
  useEffect(() => setReplaying(false), [points])

  // ── layout ──
  const scatterLayout = useMemo(() => computeLayout('scatter', points), [points])
  const [ls, setLs] = useState(null)
  const current = ls && ls.points === points ? ls : { points, kind: 'scatter', layout: scatterLayout }
  const [pending, setPending] = useState(null)
  const reqId = useRef(0)
  const switchTo = useCallback(
    (kind) => {
      const id = ++reqId.current
      setPending(kind)
      requestLayout(kind, points)
        .then((L) => {
          if (id !== reqId.current) return
          setLs({ points, kind, layout: L })
          onLayoutChange?.(kind)
        })
        .finally(() => id === reqId.current && setPending(null))
    },
    [points, onLayoutChange],
  )
  useEffect(() => {
    if (layoutProp && layoutProp !== current.kind) switchTo(layoutProp)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layoutProp])

  // ── colour ──
  const modes = useMemo(() => {
    const m = []
    if (points.categories.length) m.push(['category', 'Category'])
    if (points.valueRange) m.push(['value', 'Value'])
    m.push(['single', 'Single'])
    return m
  }, [points])
  const [colorMode, setColorMode] = useState(modes[0][0])
  useEffect(() => setColorMode(modes[0][0]), [modes])
  const colors = useMemo(() => colorArray(points, colorMode), [points, colorMode])

  // ── filters ──
  const [range, setRange] = useState([0, 1])
  const [catMask, setCatMask] = useState(ALL_ON)
  const [pointScale, setPointScale] = useState(1)
  const [repel, setRepel] = useState(() => !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)
  const [glow, setGlow] = useState(true)
  const [tool, setTool] = useState('pan')
  const [lensLocked, setLensLocked] = useState(false)
  const [lifted, setLifted] = useState(false)
  const [pinned, setPinned] = useState(-1)
  const [selection, setSelection] = useState(null) // { sel: Uint8Array, count }
  const pinCard = useRef(null)
  const [hover, setHover] = useState(null)
  const [legendFocus, setLegendFocus] = useState(null)
  useEffect(() => {
    setRange([0, 1])
    setCatMask(ALL_ON())
    setHover(null)
    setPinned(-1)
    setSelection(null)
    setLifted(false)
  }, [points])

  const heightLabel = useMemo(
    () =>
      points.valueRange
        ? { name: mapping.value, min: formatNumber(points.valueRange[0]), max: formatNumber(points.valueRange[1]) }
        : null,
    [points, mapping.value],
  )
  const toggleLift = useCallback(() => {
    if (!points.valueRange) return
    setLifted((v) => {
      if (!v) {
        setTool('pan')
        setLensLocked(false)
      }
      return !v
    })
  }, [points])

  const onPin = useCallback((i) => setPinned(i), [])
  const onSelect = useCallback((sel, count) => setSelection(sel ? { sel, count } : null), [])

  // What the lasso caught: value summary and the groups it contains.
  const selStats = useMemo(() => {
    if (!selection) return null
    const vr = points.valueRange
    const vals = []
    const byCat = new Map()
    for (let i = 0; i < points.count; i++) {
      if (!selection.sel[i]) continue
      if (vr && points.values[i] >= 0) vals.push(points.values[i])
      const c = points.cats[i]
      if (c >= 0) byCat.set(c, (byCat.get(c) || 0) + 1)
    }
    let value = null
    if (vals.length) {
      const sorted = Float32Array.from(vals).sort()
      const raw = (t) => vr[0] + t * (vr[1] - vr[0])
      const mid = sorted.length >> 1
      value = {
        min: raw(sorted[0]),
        median: raw(sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2),
        max: raw(sorted[sorted.length - 1]),
      }
    }
    const groups = points.categories
      .map((c) => ({ ...c, n: byCat.get(c.slot) || 0 }))
      .filter((c) => c.n > 0)
      .sort((a, b) => b.n - a.n)
    return { value, groups }
  }, [selection, points])

  const visibility = useMemo(() => {
    const vis = new Float32Array(points.count)
    const [lo, hi] = range
    for (let i = 0; i < points.count; i++) {
      const v = points.values[i]
      const c = points.cats[i]
      vis[i] = (v >= 0 && (v < lo - 1e-6 || v > hi + 1e-6)) || (c >= 0 && !catMask[c]) ? 0 : 1
    }
    return vis
  }, [points, range, catMask])
  const visibleCount = useMemo(() => visibility.reduce((a, v) => a + v, 0), [visibility])

  // ── summary of what is shown (deferred so dragging the range stays smooth) ──
  const deferredVis = useDeferredValue(visibility)
  const stats = useMemo(() => {
    const vr = points.valueRange
    if (!vr || deferredVis.length !== points.count) return null
    const vals = []
    for (let i = 0; i < points.count; i++) if (deferredVis[i] && points.values[i] >= 0) vals.push(points.values[i])
    if (!vals.length) return { min: null, median: null, max: null }
    const sorted = Float32Array.from(vals).sort()
    const raw = (t) => vr[0] + t * (vr[1] - vr[0])
    const mid = sorted.length >> 1
    const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
    return { min: raw(sorted[0]), median: raw(median), max: raw(sorted[sorted.length - 1]) }
  }, [points, deferredVis])

  // ── highlight: legend hover is strong; a hovered point lightly highlights its group ──
  const hoverCat = hover && points.categories.length ? points.cats[hover.index] : -1
  const focus = useMemo(
    () =>
      legendFocus !== null
        ? { slot: legendFocus, dim: 0.2 }
        : hoverCat >= 0 && colorMode === 'category'
          ? { slot: hoverCat, dim: 0.55 }
          : null,
    [legendFocus, hoverCat, colorMode],
  )

  const overlay = useMemo(
    () =>
      makeOverlay({
        layout: current.layout,
        points,
        mapping,
        showAxes: !compact,
        focusSlot: focus?.slot ?? null,
      }),
    [current.layout, points, mapping, compact, focus?.slot],
  )

  const onHover = useCallback((h) => setHover(h), [])

  useEffect(() => {
    if (compact) return
    const onKey = (e) => {
      if (e.target.closest('input, textarea, select, [contenteditable]')) return
      if (e.key === 'Escape') {
        setTool('pan')
        cloud.current?.unpin()
        cloud.current?.clearSelection()
        return
      }
      if (e.key === 'd' || e.key === 'D') return toggleLift()
      if (e.key === 'l' || e.key === 'L') return !lifted && setTool((t) => (t === 'lasso' ? 'pan' : 'lasso'))
      if (e.key === '+' || e.key === '=') cloud.current?.zoomIn()
      else if (e.key === '-' || e.key === '_') cloud.current?.zoomOut()
      else if (e.key === '0') cloud.current?.reset()
      else if ((e.key === 'r' || e.key === 'R') && sequences.length) setReplaying((v) => !v)
      else if (/^[1-4]$/.test(e.key)) {
        const l = layouts[+e.key - 1]
        if (l?.enabled) switchTo(l.id)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [compact, layouts, switchTo, sequences.length, toggleLift, lifted])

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
  const maxCatCount = Math.max(1, ...points.categories.map((c) => c.count))
  const filtered = visibleCount < points.count

  return (
    <div className={`explorer ${compact ? 'compact' : ''}`}>
      <ParticleCloud
        ref={cloud}
        className="explorer-canvas"
        points={points}
        colors={colors}
        layout={current.layout}
        overlay={overlay}
        visibility={visibility}
        focus={focus}
        insets={insets}
        pointScale={pointScale}
        repel={repel}
        glow={glow}
        tool={tool}
        lensLocked={lensLocked}
        lift={lifted}
        heightLabel={heightLabel}
        pinCard={pinCard}
        onPin={onPin}
        onSelect={onSelect}
        quality={quality}
        vignette={!compact}
        reducedMotion={reduced}
        onHover={onHover}
      />

      {!compact && (
        <header className="explorer-top">
          <div className="explorer-title">
            <h1>{title}</h1>
            <p className="muted">
              <span className="num">{visibleCount.toLocaleString()}</span> of{' '}
              <span className="num">{points.count.toLocaleString()}</span> points shown
              {points.skipped > 0 && `, ${points.skipped.toLocaleString()} rows without valid coordinates`}
              {meta && <>. {meta}.</>}
            </p>
          </div>
          <div className="explorer-actions">{actions}</div>
        </header>
      )}

      {!compact && (
        <aside className="panel explorer-panel" aria-label="View controls">
          {selection && selStats && (
            <section className="selection-section">
              <h3 className="row-between">
                <span>
                  <span className="num">{selection.count.toLocaleString()}</span> points selected
                </span>
                <button className="link-btn" onClick={() => cloud.current?.clearSelection()}>
                  Clear
                </button>
              </h3>
              {selStats.value && (
                <dl className="stats">
                  <div>
                    <dt>Lowest</dt>
                    <dd className="num">{formatNumber(selStats.value.min)}</dd>
                  </div>
                  <div>
                    <dt>Median</dt>
                    <dd className="num">{formatNumber(selStats.value.median)}</dd>
                  </div>
                  <div>
                    <dt>Highest</dt>
                    <dd className="num">{formatNumber(selStats.value.max)}</dd>
                  </div>
                </dl>
              )}
              {selStats.groups.length > 0 && (
                <ul className="sel-groups">
                  {selStats.groups.slice(0, 5).map((g) => (
                    <li key={g.slot}>
                      <span className="swatch" style={{ background: g.color, borderColor: g.color }} />
                      <span className="legend-name">{g.name}</span>
                      <span className="legend-count">{Math.round((g.n / selection.count) * 100)}%</span>
                    </li>
                  ))}
                </ul>
              )}
              <button className="btn small outline" onClick={() => cloud.current?.fitSelection()}>
                Zoom to selection
              </button>
            </section>
          )}
          {stats && (
            <section>
              <h3>{mapping.value} of shown points</h3>
              <dl className="stats">
                <div>
                  <dt>Lowest</dt>
                  <dd className="num">{formatNumber(stats.min)}</dd>
                </div>
                <div>
                  <dt>Median</dt>
                  <dd className="num">{formatNumber(stats.median)}</dd>
                </div>
                <div>
                  <dt>Highest</dt>
                  <dd className="num">{formatNumber(stats.max)}</dd>
                </div>
              </dl>
            </section>
          )}

          {modes.length > 1 && (
            <section>
              <h3>Colour by</h3>
              <div className="segmented" role="radiogroup" aria-label="Colour by">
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
              <h3>Show {mapping.value} between</h3>
              {colorMode === 'value' && (
                <div
                  className="ramp"
                  style={{ background: `linear-gradient(90deg, ${SEQUENTIAL_STOPS.join(',')})` }}
                  aria-hidden
                />
              )}
              <RangeSlider value={range} onChange={setRange} />
              <div className="range-labels">
                <span>{formatNumber(valAt(range[0]))}</span>
                <span>{formatNumber(valAt(range[1]))}</span>
              </div>
              {(range[0] > 0 || range[1] < 1) && (
                <button className="link-btn" onClick={() => setRange([0, 1])}>
                  Show the full range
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
              <ul className="legend" onMouseLeave={() => setLegendFocus(null)}>
                {points.categories.map((c) => (
                  <li key={c.slot}>
                    <button
                      className={catMask[c.slot] ? '' : 'off'}
                      aria-pressed={catMask[c.slot]}
                      onClick={(e) => toggleCat(c.slot, e.altKey || e.metaKey)}
                      onDoubleClick={() => toggleCat(c.slot, true)}
                      onMouseEnter={() => catMask[c.slot] && setLegendFocus(c.slot)}
                      onFocus={() => catMask[c.slot] && setLegendFocus(c.slot)}
                      onBlur={() => setLegendFocus(null)}
                      title={c.members ? c.members.slice(0, 30).join(', ') : undefined}
                    >
                      <span
                        className="swatch"
                        style={{ background: colorMode === 'category' ? c.color : 'transparent', borderColor: c.color }}
                      />
                      <span className="legend-name">{c.name}</span>
                      <span className="legend-count">{c.count.toLocaleString()}</span>
                      <span
                        className="legend-bar"
                        style={{ width: `${(c.count / maxCatCount) * 100}%`, background: c.color }}
                        aria-hidden
                      />
                    </button>
                  </li>
                ))}
              </ul>
              <p className="hint">Point at a group to find it. Click to hide or show; double-click to show only it.</p>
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
              <span>Pointer pushes points</span>
            </label>
            <label className="check-row">
              <input type="checkbox" checked={glow} onChange={(e) => setGlow(e.target.checked)} />
              <span>Glow where points overlap</span>
            </label>
          </section>
        </aside>
      )}

      {!compact && replaying && (
        <div className="layout-switch">
          <ReplayBar
            controller={cloud}
            rows={rows}
            points={points}
            columns={sequences}
            reduced={reduced}
            onClose={() => setReplaying(false)}
          />
        </div>
      )}

      {!compact && !replaying && (
        <nav className="layout-switch" aria-label="Arrange points">
          <div className="segmented">
            {layouts.map((l, i) => (
              <button
                key={l.id}
                className={current.kind === l.id ? 'on' : ''}
                aria-pressed={current.kind === l.id}
                aria-busy={pending === l.id}
                disabled={!l.enabled}
                title={l.enabled ? `${l.label} (key ${i + 1})` : l.reason}
                onClick={() => switchTo(l.id)}
              >
                <LayoutIcon id={l.id} />
                {l.label}
              </button>
            ))}
            <span className="seg-divider" aria-hidden />
            <button
              className={lifted ? 'on' : ''}
              aria-pressed={lifted}
              disabled={!points.valueRange}
              title={points.valueRange ? `Lift into 3D by ${mapping.value} (key D)` : 'Needs a value column'}
              onClick={toggleLift}
            >
              <LiftIcon />
              3D
            </button>
            {sequences.length > 0 && (
              <>
                <button title={`Replay by ${sequences[0].name} (key R)`} onClick={() => setReplaying(true)}>
                  <ReplayIcon />
                  Replay
                </button>
              </>
            )}
          </div>
        </nav>
      )}

      {!compact && (
        <div className="zoom-controls" role="group" aria-label="Zoom">
          <button onClick={() => cloud.current?.zoomIn()} aria-label="Zoom in" title="Zoom in (+)">
            +
          </button>
          <button onClick={() => cloud.current?.zoomOut()} aria-label="Zoom out" title="Zoom out (−)">
            −
          </button>
          <button onClick={() => cloud.current?.reset()} aria-label="Show everything" title="Show everything (0)">
            <FitIcon />
          </button>
          {filtered && (
            <button onClick={() => cloud.current?.fitVisible()} aria-label="Zoom to shown points" title="Zoom to shown points">
              <FitShownIcon />
            </button>
          )}
          <button
            className={tool === 'lasso' ? 'on' : ''}
            aria-pressed={tool === 'lasso'}
            disabled={lifted}
            onClick={() => setTool((t) => (t === 'lasso' ? 'pan' : 'lasso'))}
            aria-label="Lasso select"
            title="Lasso select (L). Draw around points to select them"
          >
            <LassoIcon />
          </button>
          <button
            className={lensLocked ? 'on' : ''}
            aria-pressed={lensLocked}
            disabled={lifted}
            onClick={() => setLensLocked((v) => !v)}
            aria-label="Magnifier"
            title="Magnifier. Or hold Shift while pointing"
          >
            <LensIcon />
          </button>
        </div>
      )}

      {!compact && tool === 'lasso' && (
        <p className="tool-hint">Draw around points to select them. Press Esc to finish.</p>
      )}
      {!compact && lifted && (
        <p className="tool-hint">
          Height shows {mapping.value}. Drag to turn the cloud; scroll to zoom.
        </p>
      )}

      {!compact && (
        <div ref={pinCard} className="pin-card" style={{ visibility: 'hidden' }} aria-live="polite">
          {pinned >= 0 && rows[points.rowIndex[pinned]] && (
            <>
              <button className="pin-close" onClick={() => cloud.current?.unpin()} aria-label="Close">
                ×
              </button>
              <RowDetails row={rows[points.rowIndex[pinned]]} mapping={mapping} />
              <p className="pin-note">Lines connect the six nearest points in this view.</p>
            </>
          )}
        </div>
      )}

      {row && hover.index !== pinned && <Tooltip row={row} mapping={mapping} x={hover.x} y={hover.y} />}
    </div>
  )
}

function LayoutIcon({ id }) {
  const common = { width: 16, height: 16, viewBox: '0 0 16 16', 'aria-hidden': true, fill: 'currentColor' }
  if (id === 'scatter')
    return (
      <svg {...common}>
        <circle cx="3.5" cy="11" r="1.4" />
        <circle cx="7" cy="5" r="1.4" />
        <circle cx="10" cy="9.5" r="1.4" />
        <circle cx="13" cy="3.5" r="1.4" />
        <circle cx="6" cy="12.5" r="1.1" />
      </svg>
    )
  if (id === 'groups')
    return (
      <svg {...common}>
        <circle cx="5" cy="8" r="3.6" />
        <circle cx="12" cy="6" r="2.4" />
        <circle cx="12" cy="12" r="1.6" />
      </svg>
    )
  if (id === 'distribution')
    return (
      <svg {...common}>
        <rect x="1.5" y="10" width="2.6" height="4.5" rx="0.6" />
        <rect x="5" y="5" width="2.6" height="9.5" rx="0.6" />
        <rect x="8.5" y="2.5" width="2.6" height="12" rx="0.6" />
        <rect x="12" y="8" width="2.6" height="6.5" rx="0.6" />
      </svg>
    )
  return (
    <svg {...common}>
      {[0, 1, 2].map((r) =>
        [0, 1, 2].map((c) => <circle key={`${r}${c}`} cx={3.5 + c * 4.5} cy={3.5 + r * 4.5} r={1.6 - r * 0.35} />),
      )}
    </svg>
  )
}

const ReplayIcon = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
    <path d="M2.5 8a5.5 5.5 0 1 0 1.6-3.9" strokeLinecap="round" />
    <path d="M2 2.5v3h3" strokeLinecap="round" strokeLinejoin="round" />
    <path d="M7 5.8v4.4L10.4 8Z" fill="currentColor" stroke="none" />
  </svg>
)

const LiftIcon = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden>
    <path d="M8 1.8 13.6 5v6.2L8 14.4 2.4 11.2V5Z" strokeLinejoin="round" />
    <path d="M2.4 5 8 8.2 13.6 5M8 8.2v6.2" strokeLinejoin="round" />
  </svg>
)

const LassoIcon = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
    <path d="M8 2.5c3.3 0 6 1.7 6 3.8S11.3 10 8 10c-1 0-1.9-.1-2.7-.4" strokeDasharray="2.2 1.6" />
    <path d="M5.3 9.6C3.4 9 2 7.8 2 6.3 2 4.2 4.7 2.5 8 2.5" />
    <path d="M4.6 9.4c-.8.8-.9 2-.2 2.8.7.8 2 .8 2.7 0" strokeLinecap="round" />
  </svg>
)
const LensIcon = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
    <circle cx="7" cy="7" r="4.6" />
    <path d="M10.4 10.4 14 14" strokeLinecap="round" />
    <circle cx="7" cy="7" r="1.3" fill="currentColor" stroke="none" />
  </svg>
)

const FitIcon = () => (
  <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
    <path d="M2 6V2h4M10 2h4v4M14 10v4h-4M6 14H2v-4" />
  </svg>
)
const FitShownIcon = () => (
  <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
    <path d="M2 6V2h4M10 2h4v4M14 10v4h-4M6 14H2v-4" />
    <circle cx="8" cy="8" r="2" fill="currentColor" stroke="none" />
  </svg>
)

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
        aria-label="Lowest value shown"
        onChange={(e) => onChange([Math.min(+e.target.value, hi), hi])}
      />
      <input
        type="range"
        min="0"
        max="1"
        step="0.001"
        value={hi}
        aria-label="Highest value shown"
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

  return (
    <div ref={ref} className="tooltip" style={pos} role="tooltip">
      <RowDetails row={row} mapping={mapping} />
    </div>
  )
}

/** A row's fields, with the mapped columns first. */
function RowDetails({ row, mapping }) {
  const title = mapping.label ? row[mapping.label] : null
  const priority = [mapping.category, mapping.value, mapping.x, mapping.y].filter(Boolean)
  const keys = [...new Set([...priority, ...Object.keys(row)])].filter((k) => k !== mapping.label)
  const shown = keys.slice(0, 14)

  return (
    <>
      {title !== null && title !== undefined && title !== '' && <div className="tooltip-title">{String(title)}</div>}
      <dl>
        {shown.map((k) => (
          <div key={k} className={priority.includes(k) ? 'key-field' : ''}>
            <dt>{k}</dt>
            <dd>
              {row[k] === null || row[k] === undefined || row[k] === ''
                ? '—'
                : typeof row[k] === 'number'
                  ? formatNumber(row[k])
                  : String(row[k])}
            </dd>
          </div>
        ))}
      </dl>
      {keys.length > shown.length && <div className="tooltip-more">{keys.length - shown.length} more fields</div>}
    </>
  )
}
