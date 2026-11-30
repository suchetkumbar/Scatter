// Finds columns that put rows in an order (dates, times, years, steps), and turns
// one into a 0..1 reveal order for Replay.
import { toNumber } from './parse.js'

const DATE_LIKE = /^\d{4}-\d{1,2}-\d{1,2}([ T]\d{1,2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$|^\d{1,2}\/\d{1,2}\/\d{2,4}$/
const SEQ_NAME = /(date|time|timestamp|year|month|day|week|period|step|order|seq|sequence|index|created|updated|discovered|when)/i

export function parseDate(v) {
  if (v instanceof Date) return v.getTime()
  if (typeof v !== 'string') return NaN
  const s = v.trim()
  if (!DATE_LIKE.test(s)) return NaN
  const t = Date.parse(s)
  return Number.isFinite(t) ? t : NaN
}

/** Columns usable for Replay, best first. kind is 'date' or 'number'. */
export function sequenceColumns(rows, columns) {
  const sample = rows.length > 2000 ? rows.filter((_, i) => i % Math.ceil(rows.length / 2000) === 0) : rows
  const out = []
  for (const c of columns) {
    let filled = 0
    let dates = 0
    for (const r of sample) {
      const v = r[c.name]
      if (v === null || v === undefined || v === '') continue
      filled++
      if (!Number.isNaN(parseDate(v))) dates++
    }
    if (filled && dates / filled >= 0.9) out.push({ name: c.name, kind: 'date', score: 3 })
    else if (c.type === 'number' && SEQ_NAME.test(c.name) && c.distinct > 1)
      out.push({ name: c.name, kind: 'number', score: /(year|date|time|step|seq|order)/i.test(c.name) ? 2 : 1 })
  }
  return out.sort((a, b) => b.score - a.score).map(({ name, kind }) => ({ name, kind }))
}

/**
 * Reveal order per point, proportional to time (so gaps in time show as pauses).
 * Points without a value come last. Returns { order, min, max, kind }.
 */
export function revealOrder(rows, points, column) {
  const n = points.count
  const raw = new Float64Array(n)
  let min = Infinity
  let max = -Infinity
  for (let i = 0; i < n; i++) {
    const v = rows[points.rowIndex[i]][column.name]
    const t = column.kind === 'date' ? parseDate(v) : toNumber(v)
    raw[i] = t
    if (!Number.isNaN(t)) {
      if (t < min) min = t
      if (t > max) max = t
    }
  }
  const span = max - min || 1
  const order = new Float32Array(n)
  for (let i = 0; i < n; i++) order[i] = Number.isNaN(raw[i]) ? 1 : (raw[i] - min) / span
  return { order, min, max, kind: column.kind }
}

export function formatSequenceValue(t, kind, span) {
  if (!Number.isFinite(t)) return ''
  if (kind === 'date') {
    const d = new Date(t)
    const days = span / 86400000
    return days > 3 * 365
      ? d.toLocaleDateString(undefined, { year: 'numeric', month: 'short' })
      : days > 2
        ? d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })
        : d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
  }
  return t.toLocaleString(undefined, { maximumFractionDigits: Math.abs(t) < 100 ? 2 : 0 })
}
