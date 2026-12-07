import { describe, expect, it } from 'vitest'

import { percentile } from './stats'

describe('percentile', () => {
  const hundred = Array.from({ length: 100 }, (_, i) => i + 1)

  it('is null for no values', () => {
    expect(percentile([], 95)).toBeNull()
  })

  it('is the value itself for one value', () => {
    expect(percentile([5], 50)).toBe(5)
  })

  it('uses nearest rank', () => {
    expect(percentile(hundred, 95)).toBe(95)
    expect(percentile(hundred, 50)).toBe(50)
    expect(percentile([3, 1, 2], 100)).toBe(3)
  })

  it('does not reorder the input', () => {
    const values = [3, 1, 2]
    percentile(values, 50)
    expect(values).toEqual([3, 1, 2])
  })
})
