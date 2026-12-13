import { describe, expect, it } from 'vitest'

import { formatMs, formatPercent, formatTokens } from './format'

describe('observability formats', () => {
  it('formats durations', () => {
    expect(formatMs(null)).toBe('—')
    expect(formatMs(850)).toBe('850 ms')
    expect(formatMs(1234)).toBe('1.2 s')
    expect(formatMs(65_000)).toBe('65 s')
  })

  it('formats token counts', () => {
    expect(formatTokens(null)).toBe('—')
    expect(formatTokens(1234)).toBe('1,234')
    expect(formatTokens(12_345)).toBe('12.3k')
    expect(formatTokens(2_500_000)).toBe('2.5M')
  })

  it('formats rates', () => {
    expect(formatPercent(null)).toBe('—')
    expect(formatPercent(0)).toBe('0%')
    expect(formatPercent(1 / 7)).toBe('14.3%')
  })
})
