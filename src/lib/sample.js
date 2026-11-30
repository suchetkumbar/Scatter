// A synthetic, deterministic sample: a made-up spiral-galaxy survey.
// It is generated (not real observations), so it can ship with the app freely.

function mulberry32(seed) {
  return function () {
    let t = (seed += 0x6d2b79f5)
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const ARMS = ['Perseus arm', 'Sagittarius arm', 'Scutum arm', 'Norma arm']
const SYLL = ['ka', 'ri', 'on', 've', 'la', 'tor', 'mi', 'zen', 'qua', 'sel', 'dra', 'po', 'ny', 'xi']

export const SAMPLE_NAME = 'Synthetic galaxy survey'
export const SAMPLE_MAPPING = {
  mode: 'xy',
  x: 'x_kpc',
  y: 'y_kpc',
  value: 'log_luminosity',
  label: 'name',
  category: 'region',
}

export function makeSampleRows(n = 9000, seed = 7) {
  const rand = mulberry32(seed)
  const gauss = () => {
    const u = Math.max(rand(), 1e-9)
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand())
  }
  const rows = []
  for (let i = 0; i < n; i++) {
    const roll = rand()
    let x, y, region, r
    if (roll < 0.14) {
      // Bulge
      r = Math.abs(gauss()) * 1.3
      const a = rand() * Math.PI * 2
      x = Math.cos(a) * r * 1.25
      y = Math.sin(a) * r * 0.85
      region = 'Core'
    } else if (roll < 0.2) {
      // Sparse halo
      r = 3 + rand() * 13
      const a = rand() * Math.PI * 2
      x = Math.cos(a) * r + gauss() * 0.8
      y = Math.sin(a) * r + gauss() * 0.8
      region = 'Halo'
    } else {
      const arm = Math.floor(rand() * ARMS.length)
      r = 1.5 + Math.pow(rand(), 0.8) * 13
      const theta = (arm / ARMS.length) * Math.PI * 2 + Math.log(r) * 2.2
      const spread = 0.25 + r * 0.06
      x = Math.cos(theta) * r + gauss() * spread
      y = Math.sin(theta) * r + gauss() * spread
      region = ARMS[arm]
    }
    const dist = Math.hypot(x, y)
    const young = region.endsWith('arm')
    const temp = Math.round(
      Math.max(2400, (young ? 9000 : 4800) + gauss() * (young ? 4500 : 1200) - dist * 90),
    )
    const lum = Math.max(0.01, Math.exp(gauss() * 1.1 + (temp - 5800) / 3500))
    const name =
      SYLL[Math.floor(rand() * SYLL.length)].toUpperCase()[0] +
      SYLL[Math.floor(rand() * SYLL.length)].slice(1) +
      SYLL[Math.floor(rand() * SYLL.length)] +
      `-${String(i + 1).padStart(4, '0')}`
    // A made-up discovery date: brighter stars tend to be found earlier (1975–2025).
    const lumRank = 1 / (1 + Math.exp(Math.log10(lum) * 1.6))
    const year = 1975 + Math.min(49.99, Math.max(0, lumRank * 46 + gauss() * 4 + 2))
    const day = new Date(Date.UTC(Math.floor(year), 0, 1) + (year % 1) * 365 * 86400000)
    rows.push({
      id: i + 1,
      name,
      x_kpc: +x.toFixed(3),
      y_kpc: +y.toFixed(3),
      region,
      log_luminosity: +Math.log10(lum).toFixed(3),
      temperature_k: temp,
      distance_kpc: +dist.toFixed(2),
      discovered: day.toISOString().slice(0, 10),
    })
  }
  return rows
}

export function makeSampleFile() {
  const rows = makeSampleRows()
  const header = Object.keys(rows[0])
  const lines = [header.join(',')]
  for (const r of rows) lines.push(header.map((h) => r[h]).join(','))
  return new File([lines.join('\n')], 'synthetic-galaxy-survey.csv', { type: 'text/csv' })
}
