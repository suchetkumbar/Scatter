import { describe, expect, it } from 'vitest'
import { makePreview, previewColor, PREVIEW_POINTS } from '../src/lib/preview.js'
import { makeSampleRows, SAMPLE_MAPPING } from '../src/lib/sample.js'

describe('dataset preview', () => {
  it('is small, bounded and well-formed', () => {
    const pv = makePreview(makeSampleRows(9000), SAMPLE_MAPPING)
    expect(pv.mode).toBe('category')
    expect(pv.p.length).toBe(PREVIEW_POINTS * 3)
    for (let i = 0; i < pv.p.length; i += 3) {
      expect(Math.abs(pv.p[i])).toBeLessThanOrEqual(1.0005)
      expect(Math.abs(pv.p[i + 1])).toBeLessThanOrEqual(1.0005)
    }
    expect(JSON.stringify(pv).length).toBeLessThan(16384)
    expect(previewColor('category', 0)).toMatch(/^#/)
  })
  it('falls back to value or single colouring', () => {
    const rows = Array.from({ length: 50 }, (_, i) => ({ x: i, y: i * i, v: i }))
    expect(makePreview(rows, { mode: 'xy', x: 'x', y: 'y', value: 'v' }).mode).toBe('value')
    expect(makePreview(rows, { mode: 'xy', x: 'x', y: 'y' }).mode).toBe('single')
    expect(makePreview(rows, { mode: 'xy', x: 'x', y: 'y' }).p.length).toBe(150)
  })
})
