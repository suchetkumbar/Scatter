import Papa from 'papaparse'

export const MAX_ROWS = 100_000
export const MAX_BYTES = 20 * 1024 * 1024

export class ParseError extends Error {}

const fmtMB = (b) => `${(b / 1024 / 1024).toFixed(1)} MB`

export function detectType(file) {
  const name = (file.name || '').toLowerCase()
  if (name.endsWith('.csv') || name.endsWith('.tsv') || name.endsWith('.txt')) return 'csv'
  if (name.endsWith('.json') || name.endsWith('.geojson')) return 'json'
  if (file.type?.includes('json')) return 'json'
  if (file.type?.includes('csv')) return 'csv'
  return null
}

/** Checks size and type before reading anything. Throws ParseError. */
export function checkFile(file) {
  const type = detectType(file)
  if (!type) throw new ParseError('Unsupported file type. Upload a .csv or .json file.')
  if (file.size > MAX_BYTES) {
    throw new ParseError(
      `This file is ${fmtMB(file.size)}. The limit is 20 MB. Trim it, or split it into smaller files.`,
    )
  }
  if (file.size === 0) throw new ParseError('This file is empty.')
  return type
}

function tooManyRows(n) {
  return new ParseError(
    `This file has more than ${MAX_ROWS.toLocaleString()} rows${
      n ? ` (${n.toLocaleString()} found)` : ''
    }. The limit is ${MAX_ROWS.toLocaleString()} rows. Sample or filter it first.`,
  )
}

/** Parses a File or Blob in the browser. Resolves { rows, fileType }. */
export async function parseFile(file, typeHint) {
  const type = typeHint || checkFile(file)
  if (type === 'csv') return { rows: await parseCsv(await file.text()), fileType: 'csv' }
  const text = await file.text()
  return { rows: parseJsonText(text), fileType: 'json' }
}

function parseCsv(input) {
  return new Promise((resolve, reject) => {
    Papa.parse(input, {
      header: true,
      dynamicTyping: true,
      skipEmptyLines: 'greedy',
      // Stop reading one row past the limit, so an oversized file fails fast.
      preview: MAX_ROWS + 1,
      transformHeader: (h, i) => (h ?? '').toString().trim() || `column_${i + 1}`,
      complete: (res) => {
        const rows = res.data
        if (rows.length > MAX_ROWS) return reject(tooManyRows())
        if (!rows.length) return reject(new ParseError('No rows found. Check that the first line is a header row.'))
        const fatal = res.errors.find((e) => e.type === 'Delimiter' && rows.length < 2)
        if (fatal) return reject(new ParseError(`Could not read this CSV: ${fatal.message}`))
        resolve(rows)
      },
      error: (err) => reject(new ParseError(`Could not read this CSV: ${err.message}`)),
    })
  })
}

export function parseJsonText(text) {
  let data
  try {
    data = JSON.parse(text)
  } catch (e) {
    throw new ParseError(`This is not valid JSON: ${e.message}`)
  }
  const rows = normalizeJson(data)
  if (rows.length > MAX_ROWS) throw tooManyRows(rows.length)
  if (!rows.length) throw new ParseError('No records found. The JSON should be an array of objects.')
  return rows
}

/** Accepts an array of objects, { data|rows|records|items: [...] }, or GeoJSON points. */
export function normalizeJson(data) {
  if (data && data.type === 'FeatureCollection' && Array.isArray(data.features)) {
    return data.features
      .filter((f) => f?.geometry?.type === 'Point')
      .map((f) => ({
        ...flatten(f.properties || {}),
        longitude: f.geometry.coordinates[0],
        latitude: f.geometry.coordinates[1],
      }))
  }
  let arr = data
  if (!Array.isArray(arr) && arr && typeof arr === 'object') {
    arr =
      ['data', 'rows', 'records', 'items', 'results'].map((k) => arr[k]).find(Array.isArray) ||
      Object.values(arr).find(Array.isArray)
  }
  if (!Array.isArray(arr)) {
    throw new ParseError('The JSON should be an array of objects (or contain one).')
  }
  return arr.filter((r) => r && typeof r === 'object' && !Array.isArray(r)).map((r) => flatten(r))
}

function flatten(obj, prefix = '', out = {}) {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k
    if (v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length <= 20) {
      flatten(v, key, out)
    } else {
      out[key] = Array.isArray(v) ? JSON.stringify(v) : v
    }
  }
  return out
}

export function toNumber(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : NaN
  if (typeof v === 'string') {
    const s = v.trim().replace(/,/g, '')
    if (s === '') return NaN
    const n = Number(s)
    return Number.isFinite(n) ? n : NaN
  }
  return NaN
}

const isBlank = (v) => v === null || v === undefined || v === ''

/** Describes every column: its type, its range and how many distinct values it has. */
export function profileColumns(rows) {
  const names = []
  const seen = new Set()
  const scan = rows.slice(0, 500)
  for (const r of scan) for (const k of Object.keys(r)) if (!seen.has(k)) (seen.add(k), names.push(k))

  const step = Math.max(1, Math.floor(rows.length / 5000))
  return names.map((name) => {
    let filled = 0
    let numeric = 0
    let min = Infinity
    let max = -Infinity
    const distinct = new Set()
    for (let i = 0; i < rows.length; i += step) {
      const v = rows[i][name]
      if (isBlank(v)) continue
      filled++
      if (distinct.size <= 1000) distinct.add(v)
      const n = toNumber(v)
      if (!Number.isNaN(n)) {
        numeric++
        if (n < min) min = n
        if (n > max) max = n
      }
    }
    const isNumber = filled > 0 && numeric / filled >= 0.9
    return {
      name,
      type: isNumber ? 'number' : 'string',
      filled,
      distinct: distinct.size,
      min: isNumber ? min : null,
      max: isNumber ? max : null,
    }
  })
}

const pick = (cols, re, type) =>
  cols.find((c) => re.test(c.name.trim()) && (!type || c.type === type))?.name || ''

/** Guesses a sensible starting mapping from the column names and types. */
export function guessMapping(cols) {
  const lat = pick(cols, /^(lat|latitude|y_?lat)$/i, 'number')
  const lng = pick(cols, /^(lng|lon|long|longitude|x_?lon)$/i, 'number')
  const nums = cols.filter((c) => c.type === 'number')
  const mode = lat && lng ? 'geo' : 'xy'
  let x = mode === 'geo' ? lng : pick(cols, /^(x|x[_ ].*|.*[_ ]x)$/i, 'number')
  let y = mode === 'geo' ? lat : pick(cols, /^(y|y[_ ].*|.*[_ ]y)$/i, 'number')
  if (!x) x = nums.find((c) => c.name !== y)?.name || ''
  if (!y) y = nums.find((c) => c.name !== x)?.name || ''
  const used = new Set([x, y])
  const value =
    pick(cols.filter((c) => !used.has(c.name)), /(value|amount|count|score|price|size|magnitude|brightness|weight|total|population)/i, 'number') ||
    ''
  const label = pick(cols, /^(name|title|label|city|id)$/i) || pick(cols, /(name|title|label)/i) || ''
  const category =
    cols.find(
      (c) =>
        c.type === 'string' &&
        c.name !== label &&
        c.distinct >= 2 &&
        c.distinct <= 50 &&
        /(category|type|group|class|kind|region|species|segment|cluster|country|status)/i.test(c.name),
    )?.name ||
    cols.find((c) => c.type === 'string' && c.name !== label && c.distinct >= 2 && c.distinct <= 20)?.name ||
    ''
  return { mode, x, y, value, label, category }
}

export function validateMapping(m, cols) {
  const byName = Object.fromEntries(cols.map((c) => [c.name, c]))
  const xl = m.mode === 'geo' ? 'Longitude' : 'X'
  const yl = m.mode === 'geo' ? 'Latitude' : 'Y'
  if (!m.x) return `Choose a ${xl} column.`
  if (!m.y) return `Choose a ${yl} column.`
  if (byName[m.x]?.type !== 'number') return `${xl} must be a numeric column.`
  if (byName[m.y]?.type !== 'number') return `${yl} must be a numeric column.`
  if (m.value && byName[m.value]?.type !== 'number') return 'Value must be a numeric column.'
  return null
}
