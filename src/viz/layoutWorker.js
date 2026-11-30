import { computeLayout } from '../lib/layouts.js'

// Runs layout maths off the main thread so the UI never stalls on large datasets.
self.onmessage = (e) => {
  const { id, kind, points } = e.data
  try {
    const L = computeLayout(kind, points)
    self.postMessage({ id, layout: L }, [L.target.buffer, L.delay.buffer])
  } catch (err) {
    self.postMessage({ id, error: err.message })
  }
}
