'use client'

import { format, parseISO } from 'date-fns'
import * as React from 'react'

const CHART_HEIGHT = 140

export interface DayValue {
  date: string
  value: number | null
}

/**
 * One series per day, drawn like the Overview's activity chart: one hue, a
 * top guide and a baseline, a hover/focus readout, and the same numbers in a
 * visually hidden table. A null day (no data) draws no bar.
 */
export function DayChart({
  days,
  caption,
  formatValue,
}: {
  days: DayValue[]
  caption: string
  formatValue: (value: number | null) => string
}) {
  const [active, setActive] = React.useState<number | null>(null)
  const max = Math.max(0, ...days.map((d) => d.value ?? 0))
  const shown = active === null ? null : days[active]

  return (
    <div className="relative">
      <div className="relative" style={{ height: CHART_HEIGHT }}>
        <div aria-hidden="true" className="absolute inset-x-0 top-0 border-t border-dashed border-border/80" />
        <div aria-hidden="true" className="absolute inset-x-0 top-1/2 border-t border-dashed border-border/45" />
        <span
          aria-hidden="true"
          className="absolute -top-2 right-0 bg-card pl-1 text-[0.6875rem] tabular-nums text-muted-foreground"
        >
          {max > 0 ? formatValue(max) : ''}
        </span>
        <div aria-hidden="true" className="absolute inset-x-0 bottom-0 border-t border-border" />

        <div className="absolute inset-0 flex items-end gap-0.5 pr-12" onMouseLeave={() => setActive(null)}>
          {days.map((day, i) => {
            const height = !day.value || max === 0 ? 0 : Math.max(2, (day.value / max) * CHART_HEIGHT)
            return (
              <button
                key={day.date}
                type="button"
                aria-label={`${format(parseISO(day.date), 'EEEE d MMMM')}: ${formatValue(day.value)}`}
                onMouseEnter={() => setActive(i)}
                onFocus={() => setActive(i)}
                onBlur={() => setActive(null)}
                className="group flex h-full flex-1 items-end justify-center rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span
                  className="w-full max-w-8 rounded-t-[4px] transition-opacity group-hover:opacity-80"
                  style={{ height, backgroundColor: 'hsl(var(--chart-1))' }}
                />
              </button>
            )
          })}
        </div>

        {shown && active !== null && (
          <div
            role="status"
            className="pointer-events-none absolute -top-1 z-10 whitespace-nowrap rounded-md border bg-popover px-2.5 py-1.5 text-xs shadow-md"
            style={{
              left: `calc(${((active + 0.5) / days.length) * 100}% - ${((active + 0.5) / days.length) * 3}rem)`,
              transform: `translate(-${((active + 0.5) / days.length) * 100}%, -100%)`,
            }}
          >
            <p className="font-medium">{format(parseISO(shown.date), 'EEE d MMM')}</p>
            <p className="tabular-nums text-muted-foreground">{formatValue(shown.value)}</p>
          </div>
        )}
      </div>

      <div aria-hidden="true" className="mt-2 flex justify-between pr-12 text-[0.6875rem] text-muted-foreground">
        <span>{days[0] && format(parseISO(days[0].date), 'd MMM')}</span>
        <span>Today</span>
      </div>

      <table className="sr-only">
        <caption>{caption}</caption>
        <tbody>
          {days.map((day) => (
            <tr key={day.date}>
              <th scope="row">{format(parseISO(day.date), 'd MMMM yyyy')}</th>
              <td>{formatValue(day.value)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
