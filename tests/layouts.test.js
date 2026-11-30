import { describe, expect, it } from 'vitest'
import { buildPoints } from '../src/lib/points.js'
import { availableLayouts, computeLayout } from '../src/lib/layouts.js'
import { makeSampleRows, SAMPLE_MAPPING } from '../src/lib/sample.js'

const points = buildPoints(makeSampleRows(3000), SAMPLE_MAPPING)
const finiteAndInside = (L, n) => {
  const { minX, maxX, minY, maxY } = L.bounds
  for (let i = 0; i < n; i++) {
    const x = L.target[i * 2], y = L.target[i * 2 + 1]
    if (!Number.isFinite(x) || !Number.isFinite(y)) return false
    if (x < minX - 1e-4 || x > maxX + 1e-4 || y < minY - 1e-4 || y > maxY + 1e-4) return false
  }
  return true
}

describe('layouts', () => {
  for (const kind of ['scatter', 'groups', 'distribution', 'ranked']) {
    it(`${kind}: one finite target per point, inside its bounds, delays in [0,1]`, () => {
      const L = computeLayout(kind, points)
      expect(L.kind).toBe(kind)
      expect(L.target.length).toBe(points.count * 2)
      expect(finiteAndInside(L, points.count)).toBe(true)
      expect(Math.min(...L.delay)).toBeGreaterThanOrEqual(0)
      expect(Math.max(...L.delay)).toBeLessThanOrEqual(1)
    })
  }

  it('groups: one labelled cluster per category, with counts', () => {
    const L = computeLayout('groups', points)
    expect(L.labels.map((l) => l.text).sort()).toEqual(points.categories.map((c) => c.name).sort())
    const total = L.labels.reduce((a, l) => a + Number(l.sub.replace(/\D/g, '')), 0)
    expect(total).toBe(points.count)
  })

  it('ranked: the highest value sits top-left, the lowest last', () => {
    const L = computeLayout('ranked', points)
    let hi = 0, lo = 0
    for (let i = 0; i < points.count; i++) {
      if (points.values[i] > points.values[hi]) hi = i
      if (points.values[i] >= 0 && points.values[i] < points.values[lo]) lo = i
    }
    expect(L.axis.first).toBe(hi)
    expect(L.axis.last).toBe(lo)
    expect(L.target[hi * 2]).toBeCloseTo(L.bounds.minX + L.axis.dot / 2)
    expect(L.target[hi * 2 + 1]).toBeCloseTo(L.bounds.maxY - L.axis.dot / 2)
  })

  it('distribution: higher values land in columns further right', () => {
    const L = computeLayout('distribution', points)
    const { x0, x1 } = L.axis
    let ok = 0, total = 0
    for (let i = 0; i < points.count; i += 37) {
      const v = points.values[i]
      if (v < 0) continue
      const col = (L.target[i * 2] - x0) / (x1 - x0)
      total++
      if (Math.abs(col - v) < 1.5 / L.axis.bins + 0.02) ok++
    }
    expect(ok).toBe(total)
    expect(L.axis.counts.reduce((a, b) => a + b, 0)).toBe(points.count)
  })

  it('reports which layouts a mapping can use', () => {
    const bare = buildPoints([{ x: 1, y: 2 }, { x: 3, y: 4 }], { mode: 'xy', x: 'x', y: 'y' })
    const av = Object.fromEntries(availableLayouts(bare).map((l) => [l.id, l.enabled]))
    expect(av).toEqual({ scatter: true, groups: false, distribution: false, ranked: false })
    expect(computeLayout('groups', bare).kind).toBe('scatter')
  })

  it('handles 100,000 points quickly', () => {
    const big = buildPoints(makeSampleRows(100000), SAMPLE_MAPPING)
    const t = performance.now()
    for (const k of ['groups', 'distribution', 'ranked']) computeLayout(k, big)
    expect(performance.now() - t).toBeLessThan(2500)
  })
})
