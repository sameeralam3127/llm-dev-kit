'use client'

import { cn } from '@/lib/utils'
import type { ObsRange } from '@/types/observability'

const RANGES: { value: ObsRange; label: string }[] = [
  { value: '24h', label: '24 h' },
  { value: '7d', label: '7 days' },
  { value: '30d', label: '30 days' },
]

export function RangeToggle({ value, onChange }: { value: ObsRange; onChange: (range: ObsRange) => void }) {
  return (
    <div role="group" aria-label="Period" className="inline-flex rounded-md border bg-card p-0.5">
      {RANGES.map((range) => (
        <button
          key={range.value}
          type="button"
          aria-pressed={value === range.value}
          onClick={() => onChange(range.value)}
          className={cn(
            'rounded px-3 py-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground',
            value === range.value && 'bg-secondary text-foreground',
          )}
        >
          {range.label}
        </button>
      ))}
    </div>
  )
}
