import { describe, expect, it } from 'vitest'
import { parseDate, revealOrder, sequenceColumns } from '../src/lib/sequence.js'
import { profileColumns } from '../src/lib/parse.js'
import { buildPoints } from '../src/lib/points.js'
import { makeSampleRows, SAMPLE_MAPPING } from '../src/lib/sample.js'

describe('sequence columns', () => {
  it('parses ISO and slash dates but not arbitrary text', () => {
    expect(parseDate('2024-03-05')).toBe(Date.UTC(2024, 2, 5))
    expect(Number.isNaN(parseDate('Perseus arm'))).toBe(true)
    expect(Number.isNaN(parseDate('12'))).toBe(true)
    expect(Number.isNaN(parseDate('3/4/2024'))).toBe(false)
  })

  it('finds the sample discovery date first, and ignores plain numbers', () => {
    const rows = makeSampleRows(500)
    const cols = profileColumns(rows)
    const seq = sequenceColumns(rows, cols)
    expect(seq[0]).toEqual({ name: 'discovered', kind: 'date' })
    expect(seq.find((s) => s.name === 'x_kpc')).toBeUndefined()
  })

  it('finds numeric year/step columns by name', () => {
    const rows = [{ year: 2001, v: 1 }, { year: 2005, v: 2 }, { year: 2003, v: 3 }]
    expect(sequenceColumns(rows, profileColumns(rows))).toEqual([{ name: 'year', kind: 'number' }])
  })

  it('reveal order is proportional to time, missing values last', () => {
    const rows = [
      { x: 0, y: 0, when: '2020-01-01' },
      { x: 1, y: 1, when: '2020-01-11' },
      { x: 2, y: 2, when: '2020-01-03' },
      { x: 3, y: 3, when: '' },
    ]
    const p = buildPoints(rows, { mode: 'xy', x: 'x', y: 'y' })
    const { order } = revealOrder(rows, p, { name: 'when', kind: 'date' })
    ;[0, 1, 0.2, 1].forEach((v, i) => expect(order[i]).toBeCloseTo(v, 6))
  })

  it('sample: brighter stars tend to be discovered earlier', () => {
    const rows = makeSampleRows(3000)
    const p = buildPoints(rows, SAMPLE_MAPPING)
    const { order } = revealOrder(rows, p, { name: 'discovered', kind: 'date' })
    let early = 0, late = 0, ne = 0, nl = 0
    for (let i = 0; i < p.count; i++) {
      if (order[i] < 0.3) (early += p.values[i]), ne++
      if (order[i] > 0.7) (late += p.values[i]), nl++
    }
    expect(early / ne).toBeGreaterThan(late / nl)
  })
})
