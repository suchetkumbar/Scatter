import { describe, expect, it } from 'vitest'
import {
  checkFile,
  guessMapping,
  MAX_BYTES,
  MAX_ROWS,
  normalizeJson,
  parseFile,
  parseJsonText,
  profileColumns,
  validateMapping,
} from '../src/lib/parse.js'
import { buildPoints, colorArray, sequential } from '../src/lib/points.js'
import { makeSampleFile, makeSampleRows, SAMPLE_MAPPING } from '../src/lib/sample.js'

const fakeFile = (name, size, type = '') => ({ name, size, type })

describe('file limits', () => {
  it('rejects files over 20 MB with a clear message', () => {
    expect(() => checkFile(fakeFile('big.csv', MAX_BYTES + 1))).toThrow(/limit is 20 MB/)
  })
  it('rejects unsupported types', () => {
    expect(() => checkFile(fakeFile('x.xlsx', 10))).toThrow(/Unsupported/)
  })
  it('accepts csv/json under the limit', () => {
    expect(checkFile(fakeFile('a.csv', 10))).toBe('csv')
    expect(checkFile(fakeFile('a.geojson', 10))).toBe('json')
  })
  it('rejects CSV with more than 100,000 rows', async () => {
    const lines = ['x,y']
    for (let i = 0; i <= MAX_ROWS; i++) lines.push(`${i},${i}`)
    const file = new File([lines.join('\n')], 'many.csv', { type: 'text/csv' })
    await expect(parseFile(file)).rejects.toThrow(/more than [0-9,. ]+ rows/)
  })
  it('accepts exactly 100,000 rows', async () => {
    const lines = ['x,y']
    for (let i = 0; i < MAX_ROWS; i++) lines.push(`${i},${i}`)
    const file = new File([lines.join('\n')], 'max.csv', { type: 'text/csv' })
    const { rows } = await parseFile(file)
    expect(rows.length).toBe(MAX_ROWS)
  })
  it('rejects JSON with more than 100,000 records', () => {
    const arr = Array.from({ length: MAX_ROWS + 1 }, (_, i) => ({ x: i, y: i }))
    expect(() => parseJsonText(JSON.stringify(arr))).toThrow(/more than [0-9,. ]+ rows/)
  })
})

describe('JSON shapes', () => {
  it('reads arrays, wrapped arrays and GeoJSON points', () => {
    expect(normalizeJson([{ a: 1 }])).toEqual([{ a: 1 }])
    expect(normalizeJson({ data: [{ a: 1, b: { c: 2 } }] })).toEqual([{ a: 1, 'b.c': 2 }])
    const geo = {
      type: 'FeatureCollection',
      features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: [10, 20] }, properties: { n: 'p' } }],
    }
    expect(normalizeJson(geo)).toEqual([{ n: 'p', longitude: 10, latitude: 20 }])
  })
  it('gives a readable error for invalid JSON', () => {
    expect(() => parseJsonText('{oops')).toThrow(/not valid JSON/)
  })
})

describe('column profiling and mapping', () => {
  const rows = [
    { City: 'A', lat: 10, lng: 20, population: 5, region: 'north' },
    { City: 'B', lat: 11, lng: 21, population: 6, region: 'south' },
    { City: 'C', lat: '12', lng: 22, population: 7, region: 'north' },
  ]
  it('detects types and guesses geo mapping', () => {
    const cols = profileColumns(rows)
    expect(cols.find((c) => c.name === 'lat').type).toBe('number')
    expect(cols.find((c) => c.name === 'City').type).toBe('string')
    const m = guessMapping(cols)
    expect(m).toMatchObject({ mode: 'geo', x: 'lng', y: 'lat', value: 'population', label: 'City', category: 'region' })
    expect(validateMapping(m, cols)).toBeNull()
    expect(validateMapping({ ...m, x: 'City' }, cols)).toMatch(/numeric/)
  })
})

describe('points', () => {
  it('normalises, skips invalid rows, and folds categories past 8 into Other', () => {
    const rows = Array.from({ length: 20 }, (_, i) => ({ x: i, y: i * 2, v: i, c: `cat${i % 10}` }))
    rows.push({ x: 'nope', y: 1, v: 1, c: 'cat0' })
    const p = buildPoints(rows, { mode: 'xy', x: 'x', y: 'y', value: 'v', category: 'c' })
    expect(p.count).toBe(20)
    expect(p.skipped).toBe(1)
    expect(Math.min(...p.positions)).toBeCloseTo(-1)
    expect(Math.max(...p.positions)).toBeCloseTo(1)
    expect(p.valueRange).toEqual([0, 19])
    expect(p.categories.length).toBe(9)
    expect(p.categories[8].name).toMatch(/^Other \(2\)/)
    expect(colorArray(p, 'value').length).toBe(60)
  })
  it('sequential ramp runs dim to bright', () => {
    const lum = (c) => c[0] * 0.2126 + c[1] * 0.7152 + c[2] * 0.0722
    expect(lum(sequential(1))).toBeGreaterThan(lum(sequential(0)))
  })
})

describe('sample dataset', () => {
  it('is deterministic and matches its preset mapping', async () => {
    expect(makeSampleRows(50)).toEqual(makeSampleRows(50))
    const { rows } = await parseFile(makeSampleFile())
    expect(rows.length).toBe(9000)
    const cols = profileColumns(rows)
    expect(validateMapping(SAMPLE_MAPPING, cols)).toBeNull()
  })
})
