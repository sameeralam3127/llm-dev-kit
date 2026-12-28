'use client'

import { AlertCircle, ArrowUpRight, type LucideIcon, RefreshCw } from 'lucide-react'
import Link from 'next/link'
import type * as React from 'react'

import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'

/** Shared table styling constants so every admin table has identical rhythm. */
export const TABLE_HEAD_CLASS =
  'border-b border-border/70 bg-muted/40 text-left text-[11px] font-medium uppercase tracking-wider text-muted-foreground'
export const TABLE_TH_CLASS = 'whitespace-nowrap px-4 py-2.5 font-medium'
export const TABLE_BODY_CLASS = 'divide-y divide-border/60'
export const TABLE_TR_CLASS = 'transition-colors hover:bg-muted/35'
export const TABLE_TD_CLASS = 'px-4 py-3'

export function AdminTableShell({
  children,
  className,
}: {
  children: React.ReactNode
  className?: string
}) {
  return (
    <div className={cn('surface-card overflow-hidden', className)}>
      <div className="overflow-x-auto">{children}</div>
    </div>
  )
}

export interface MetricCardProps {
  label: string
  value: number | string | null
  hint?: string | undefined
  icon?: LucideIcon | undefined
  href?: string | undefined
  badge?: React.ReactNode | undefined
  className?: string | undefined
}

/**
 * Compact, information-dense KPI tile inspired by Linear/Vercel/Stripe:
 * clear label, prominent tabular numeral, subtle icon chip, optional link.
 */
export function MetricCard({
  label,
  value,
  hint,
  icon: Icon,
  href,
  badge,
  className,
}: MetricCardProps) {
  const body = (
    <>
      <dt className="truncate pr-9 text-xs font-medium text-muted-foreground">{label}</dt>
      {Icon && (
        <span
          className="absolute right-4 top-4 flex size-7 items-center justify-center rounded-lg border border-border/80 bg-muted/50 text-muted-foreground transition-colors group-hover/metric:border-primary/25 group-hover/metric:bg-primary/10 group-hover/metric:text-primary"
          aria-hidden="true"
        >
          <Icon className="size-3.5" aria-hidden="true" />
        </span>
      )}
      <dd className="mt-2.5 flex items-center justify-between gap-2">
        <span className="flex min-w-0 items-center gap-2">
          <span className="truncate text-2xl font-semibold tabular-nums tracking-tight text-foreground">
            {value ?? '—'}
          </span>
          {badge}
        </span>
        {href && (
          <ArrowUpRight
            className="size-3.5 shrink-0 text-muted-foreground/50 opacity-0 transition-all group-hover/metric:translate-x-0.5 group-hover/metric:-translate-y-0.5 group-hover/metric:text-primary group-hover/metric:opacity-100"
            aria-hidden="true"
          />
        )}
      </dd>
      {hint && <dd className="mt-1 truncate text-xs text-muted-foreground">{hint}</dd>}
    </>
  )

  if (href) {
    return (
      <div
        className={cn(
          'surface-card group/metric relative p-4 transition-all duration-150 hover:border-primary/35 hover:bg-card hover:shadow-sm',
          className,
        )}
      >
        <Link href={href} className="block focus-visible:outline-none">
          <span className="absolute inset-0 rounded-2xl" aria-hidden="true" />
          {body}
        </Link>
      </div>
    )
  }

  return <div className={cn('surface-card group/metric relative p-4', className)}>{body}</div>
}

export function TableSkeleton({ rows = 5, columns = 5 }: { rows?: number; columns?: number }) {
  return (
    <div className="surface-card overflow-hidden" aria-busy="true" aria-label="Loading table">
      <div className="border-b border-border/70 bg-muted/40 px-4 py-3">
        <div className="flex gap-6">
          {Array.from({ length: columns }, (_, col) => (
            <Skeleton key={col} className="h-3 w-20" />
          ))}
        </div>
      </div>
      <div className="divide-y divide-border/60">
        {Array.from({ length: rows }, (_, row) => (
          <div key={row} className="flex items-center gap-6 px-4 py-3.5">
            {Array.from({ length: columns }, (_, col) => (
              <Skeleton
                key={col}
                className={cn('h-4', col === 0 ? 'w-44 max-w-[30%]' : 'w-20 flex-1 max-w-[8rem]')}
              />
            ))}
          </div>
        ))}
      </div>
    </div>
  )
}

export function EmptyState({
  icon: Icon,
  title,
  description,
  action,
  className,
}: {
  icon: LucideIcon
  title: string
  description?: string
  action?: React.ReactNode
  className?: string
}) {
  return (
    <div className={cn('flex flex-col items-center justify-center px-6 py-12 text-center', className)}>
      <span className="mb-3 flex size-10 items-center justify-center rounded-xl border border-border/80 bg-muted/50 text-muted-foreground">
        <Icon className="size-4.5" aria-hidden="true" />
      </span>
      <p className="text-sm font-medium text-foreground">{title}</p>
      {description && (
        <p className="mt-1 max-w-sm text-xs leading-5 text-muted-foreground">{description}</p>
      )}
      {action && <div className="mt-4">{action}</div>}
    </div>
  )
}

export function ErrorBanner({
  title = 'Could not load data',
  message,
  onRetry,
  className,
}: {
  title?: string
  message: string
  onRetry?: () => void
  className?: string
}) {
  return (
    <div
      role="alert"
      className={cn(
        'flex flex-col gap-3 rounded-xl border border-destructive/30 bg-destructive/5 px-4 py-3.5 text-sm sm:flex-row sm:items-center sm:justify-between',
        className,
      )}
    >
      <div className="flex items-start gap-2.5">
        <AlertCircle className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden="true" />
        <div className="min-w-0">
          <p className="font-medium text-foreground">{title}</p>
          <p className="mt-0.5 break-words text-xs text-muted-foreground">{message}</p>
        </div>
      </div>
      {onRetry && (
        <Button variant="outline" size="sm" onClick={onRetry} className="shrink-0 gap-1.5">
          <RefreshCw className="size-3.5" aria-hidden="true" />
          Retry
        </Button>
      )}
    </div>
  )
}
