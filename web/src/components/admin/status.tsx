import { cn } from '@/lib/utils'
import type { CheckStatus } from '@/types/admin'

export const STATUS: Record<CheckStatus, { label: string; dot: string; pill: string }> = {
  ok: {
    label: 'OK',
    dot: 'bg-emerald-500',
    pill: 'border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400',
  },
  degraded: {
    label: 'Degraded',
    dot: 'bg-amber-500',
    pill: 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400',
  },
  down: {
    label: 'Down',
    dot: 'bg-red-500',
    pill: 'border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-400',
  },
  off: {
    label: 'Off',
    dot: 'bg-muted-foreground/45',
    pill: 'border-border/80 bg-muted/60 text-muted-foreground',
  },
}

/** A status dot that always comes with its label, so it never relies on colour alone. */
export function StatusLabel({
  status,
  label,
  className,
}: {
  status: CheckStatus
  /** Replaces the status's own word, e.g. "On" for a setting. */
  label?: string
  className?: string
}) {
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium leading-4 whitespace-nowrap',
        STATUS[status].pill,
        className,
      )}
    >
      <span
        aria-hidden="true"
        className={cn('size-1.5 shrink-0 rounded-full', STATUS[status].dot)}
      />
      {label ?? STATUS[status].label}
    </span>
  )
}

/** The worst status among `statuses`, for a one-word summary. */
export function overallStatus(statuses: CheckStatus[]): CheckStatus {
  if (statuses.includes('down')) return 'down'
  if (statuses.includes('degraded')) return 'degraded'
  return 'ok'
}
