'use client'

import { formatDistanceToNow } from 'date-fns'
import {
  Cpu,
  Database,
  ExternalLink,
  Globe,
  HardDrive,
  RefreshCw,
  Server,
  ShieldCheck,
} from 'lucide-react'
import type * as React from 'react'

import { ErrorBanner } from '@/components/admin/admin-primitives'
import { Panel } from '@/components/admin/page-header'
import { overallStatus, StatusLabel } from '@/components/admin/status'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { useAdminHealth } from '@/hooks/use-admin'
import { cn } from '@/lib/utils'

function iconForService(name: string): React.ComponentType<{ className?: string }> {
  const lower = name.toLowerCase()
  if (lower.includes('web')) return Globe
  if (lower.includes('postgres') || lower.includes('database') || lower.includes('sqlite'))
    return Database
  if (lower.includes('redis') || lower.includes('cache')) return HardDrive
  if (lower.includes('ollama') || lower.includes('model') || lower.includes('llm')) return Cpu
  if (lower.includes('auth') || lower.includes('sso')) return ShieldCheck
  return Server
}

/** `dashboardUrl` adds a link to an external dashboard such as Grafana. */
export function HealthPanel({ dashboardUrl = null }: { dashboardUrl?: string | null }) {
  const health = useAdminHealth()
  const data = health.data
  const overall = data?.checks.length ? overallStatus(data.checks.map((c) => c.status)) : null

  return (
    <Panel
      title="Service health"
      description={
        data
          ? `Checked ${formatDistanceToNow(new Date(data.checkedAt), { addSuffix: true })} · auto-refreshes every 30 seconds`
          : 'Checking all configured services…'
      }
      actions={
        <>
          {overall && (
            <StatusLabel
              status={overall}
              label={
                overall === 'ok'
                  ? 'All healthy'
                  : overall === 'degraded'
                    ? 'Degraded'
                    : 'Unavailable'
              }
            />
          )}
          {dashboardUrl && (
            <Button asChild variant="outline" size="sm" className="h-8 gap-1.5 text-xs">
              <a href={dashboardUrl} target="_blank" rel="noopener noreferrer">
                <ExternalLink className="size-3.5" aria-hidden="true" />
                Dashboards
              </a>
            </Button>
          )}
          <Button
            variant="outline"
            size="sm"
            onClick={() => void health.refetch()}
            disabled={health.isFetching}
            className="h-8 gap-1.5 text-xs"
          >
            <RefreshCw
              className={cn('size-3.5', health.isFetching && 'animate-spin')}
              aria-hidden="true"
            />
            Check now
          </Button>
        </>
      }
    >
      {health.isError ? (
        <div className="p-5">
          <ErrorBanner
            title="Could not run health checks"
            message={health.error.message}
            onRetry={() => void health.refetch()}
          />
        </div>
      ) : (
        <ul className="grid gap-3 p-5 sm:grid-cols-2 lg:grid-cols-3">
          {data
            ? data.checks.map((check) => {
                const Icon = iconForService(check.name)
                return (
                  <li
                    key={check.name}
                    className={cn(
                      'rounded-xl border bg-background/60 p-4 transition-colors',
                      check.status === 'down'
                        ? 'border-red-500/35 bg-red-500/[0.03]'
                        : check.status === 'degraded'
                          ? 'border-amber-500/35 bg-amber-500/[0.03]'
                          : 'border-border/80',
                    )}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border/70 bg-muted/50 text-muted-foreground">
                          <Icon className="size-4" aria-hidden="true" />
                        </span>
                        <span className="truncate text-sm font-medium text-foreground">
                          {check.name}
                        </span>
                      </div>
                      <StatusLabel status={check.status} />
                    </div>
                    <p className="mt-2.5 text-xs leading-5 text-muted-foreground">{check.detail}</p>
                  </li>
                )
              })
            : Array.from({ length: 6 }, (_, i) => (
                <li key={i} className="rounded-xl border border-border/80 p-4">
                  <div className="flex items-center justify-between gap-2">
                    <Skeleton className="h-5 w-2/3" />
                    <Skeleton className="h-5 w-12 rounded-full" />
                  </div>
                  <Skeleton className="mt-3 h-3 w-full" />
                </li>
              ))}
        </ul>
      )}
      {data?.traceId && (
        <div className="border-t border-border/60 bg-muted/25 px-5 py-2.5 text-[11px] text-muted-foreground">
          Health check trace:{' '}
          <code className="select-all break-all rounded bg-muted px-1.5 py-0.5 font-mono text-[11px]">
            {data.traceId}
          </code>
        </div>
      )}
    </Panel>
  )
}
