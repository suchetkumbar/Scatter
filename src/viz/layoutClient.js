import { computeLayout } from '../lib/layouts.js'

let worker = null
let seq = 0
const waiting = new Map()

function getWorker() {
  if (worker !== null) return worker
  try {
    worker = new Worker(new URL('./layoutWorker.js', import.meta.url), { type: 'module' })
    worker.onmessage = (e) => {
      const { id, layout, error } = e.data
      const w = waiting.get(id)
      if (!w) return
      waiting.delete(id)
      error ? w.reject(new Error(error)) : w.resolve(layout)
    }
    worker.onerror = () => {
      // Fall back to the main thread for this and later requests.
      for (const [, w] of waiting) w.fallback()
      waiting.clear()
      worker = false
    }
  } catch {
    worker = false
  }
  return worker
}

/** The fields of buildPoints() output that layouts read (copied, so the originals stay usable). */
function payload(points) {
  return {
    count: points.count,
    positions: points.positions,
    values: points.values,
    cats: points.cats,
    categories: points.categories.map(({ name, count, slot, color }) => ({ name, count, slot, color })),
    valueRange: points.valueRange,
  }
}

/** Computes a layout, in a worker when available. Scatter is instant, so it stays on the main thread. */
export function requestLayout(kind, points) {
  if (kind === 'scatter' || points.count < 4000) return Promise.resolve(computeLayout(kind, points))
  const w = getWorker()
  if (!w) return Promise.resolve(computeLayout(kind, points))
  return new Promise((resolve, reject) => {
    const id = ++seq
    waiting.set(id, { resolve, reject, fallback: () => resolve(computeLayout(kind, points)) })
    w.postMessage({ id, kind, points: payload(points) })
  })
}
