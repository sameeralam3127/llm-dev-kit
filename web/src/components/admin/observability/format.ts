const DASH = '—'

/** "850 ms" under a second, "1.2 s" under ten, whole seconds after that. */
export function formatMs(ms: number | null): string {
  if (ms === null) return DASH
  if (ms < 1000) return `${Math.round(ms)} ms`
  const seconds = ms / 1000
  return seconds < 10 ? `${seconds.toFixed(1)} s` : `${Math.round(seconds)} s`
}

/** Exact under ten thousand, then "12.3k" and "2.5M". */
export function formatTokens(n: number | null): string {
  if (n === null) return DASH
  if (n < 10_000) return n.toLocaleString('en-US')
  if (n < 1_000_000) return `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k`
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`
}

export function formatPercent(rate: number | null): string {
  if (rate === null) return DASH
  return `${(rate * 100).toFixed(1).replace(/\.0$/, '')}%`
}
