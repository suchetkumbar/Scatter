import { afterEach, describe, expect, it, vi } from 'vitest'
import { fadeTicks } from '../src/viz/axes.js'

describe('fadeTicks', () => {
  let now = 1000
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  afterEach(() => (now += 10000))

  const alphas = (id, values) => fadeTicks(id, values).map((t) => t.a)

  it('keeps settled ticks fully opaque while the view is still', () => {
    alphas('still', [0, 5, 10])
    for (let i = 0; i < 20; i++) {
      now += 5
      expect(alphas('still', [0, 5, 10])).toEqual([1, 1, 1])
    }
  })

  it('fades a new tick in and an old one out, then settles', () => {
    alphas('change', [0, 5])
    now += 110
    const mid = fadeTicks('change', [5, 10])
    expect(mid.find((t) => t.v === 0).a).toBeCloseTo(0.5, 1)
    expect(mid.find((t) => t.v === 10).a).toBeCloseTo(0.5, 1)
    expect(mid.find((t) => t.v === 5).a).toBe(1)
    for (let i = 0; i < 5; i++) {
      now += 100
      fadeTicks('change', [5, 10])
    }
    now += 16
    expect(fadeTicks('change', [5, 10])).toEqual([
      { v: 5, a: 1 },
      { v: 10, a: 1 },
    ])
  })
})
