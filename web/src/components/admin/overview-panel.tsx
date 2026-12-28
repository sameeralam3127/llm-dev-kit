'use client'

import { formatDistanceToNow } from 'date-fns'
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  BarChart3,
  Cpu,
  Database,
  FileUp,
  KeyRound,
  MessageSquare,
  MessagesSquare,
  Plug,
  UserPlus,
  Users,
} from 'lucide-react'
import Link from 'next/link'
import type * as React from 'react'

import { ActivityChart } from '@/components/admin/activity-chart'
import {
  EmptyState,
  ErrorBanner,
  MetricCard,
  TABLE_BODY_CLASS,
  TABLE_HEAD_CLASS,
  TABLE_TD_CLASS,
  TABLE_TH_CLASS,
  TABLE_TR_CLASS,
} from '@/components/admin/admin-primitives'
import { Panel } from '@/components/admin/page-header'
import { overallStatus, STATUS, StatusLabel } from '@/components/admin/status'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { useAdminHealth, useAdminOverview, usePluginInventory } from '@/hooks/use-admin'
import { useModels } from '@/hooks/use-models'
import { ROUTES } from '@/lib/constants'
import type { CheckStatus } from '@/types/admin'

function SectionLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <Link
      href={href}
      className="inline-flex items-center gap-1 text-xs font-medium text-primary transition-colors hover:underline"
    >
      {children}
      <ArrowRight className="size-3" aria-hidden="true" />
    </Link>
  )
}

/** "6 OK · 1 off": a service that is switched off is not a problem. */
function serviceSummary(statuses: CheckStatus[]): string {
  const count = (status: CheckStatus) => statuses.filter((s) => s === status).length
  return (['ok', 'degraded', 'down', 'off'] as const)
    .filter((status) => count(status) > 0)
    .map((status) => `${count(status)} ${status === 'ok' ? 'OK' : STATUS[status].label.toLowerCase()}`)
    .join(' · ')
}

export function OverviewPanel() {
  const overview = useAdminOverview()
  const health = useAdminHealth()
  const models = useModels()
  const plugins = usePluginInventory()

  const counts = overview.data?.counts
  const checks = health.data?.checks ?? []
  const overall = checks.length ? overallStatus(checks.map((c) => c.status)) : null
  const questions = overview.data?.activity.reduce((sum, day) => sum + day.messages, 0) ?? 0
  const activePlugins = plugins.data
    ? plugins.data.plugins.filter((p) => p.enabled || p.locked).length
    : null
  const totalPlugins = plugins.data?.plugins.length ?? 0

  // Aggregate real per-model message distribution from overview.data.usage.
  const modelTotals = (() => {
    const map = new Map<string, { chats: number; messages: number }>()
    for (const row of overview.data?.usage ?? []) {
      const prev = map.get(row.model) ?? { chats: 0, messages: 0 }
      map.set(row.model, { chats: prev.chats + row.chats, messages: prev.messages + row.messages })
    }
    return [...map.entries()]
      .map(([model, stats]) => ({ model, ...stats }))
      .sort((a, b) => b.messages - a.messages)
  })()
  const totalModelMessages = modelTotals.reduce((sum, row) => sum + row.messages, 0)

  if (overview.isError) {
    return (
      <ErrorBanner
        title="Could not load overview"
        message={overview.error.message}
        onRetry={() => void overview.refetch()}
      />
    )
  }

  return (
    <div className="space-y-6">
      {(overall === 'down' || overall === 'degraded') && (
        <div
          role="status"
          className="flex flex-col gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="flex items-start gap-2.5 text-amber-900 dark:text-amber-200">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <p>
              <span className="font-medium">
                {overall === 'down' ? 'Service outage detected.' : 'Some services are degraded.'}
              </span>{' '}
              {serviceSummary(checks.map((c) => c.status))}
            </p>
          </div>
          <Button asChild variant="outline" size="sm" className="shrink-0">
            <Link href={ROUTES.adminSystem}>Inspect health</Link>
          </Button>
        </div>
      )}

      {/* Primary KPI Grid */}
      <dl className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {counts ? (
          <>
            <MetricCard
              label="Total users"
              value={counts.users.toLocaleString('en-US')}
              hint={`${counts.admins} admin${counts.admins === 1 ? '' : 's'}`}
              icon={Users}
              href={ROUTES.adminUsers}
            />
            <MetricCard
              label="Conversations"
              value={counts.chats.toLocaleString('en-US')}
              hint={`${counts.sharedChats} shared`}
              icon={MessageSquare}
            />
            <MetricCard
              label="Messages"
              value={counts.messages.toLocaleString('en-US')}
              hint={`${questions.toLocaleString('en-US')} in last 14 days`}
              icon={MessagesSquare}
              href={ROUTES.adminObservability}
            />
            <MetricCard
              label="Active API keys"
              value={counts.apiKeys.toLocaleString('en-US')}
              hint="Non-revoked keys"
              icon={KeyRound}
              href={ROUTES.adminApiKeys}
            />
            <MetricCard
              label="Indexed chunks"
              value={
                health.data?.counts.indexedChunks !== undefined &&
                health.data?.counts.indexedChunks !== null
                  ? health.data.counts.indexedChunks.toLocaleString('en-US')
                  : null
              }
              hint="Knowledge base vectors"
              icon={Database}
              href={ROUTES.adminDocuments}
            />
            <MetricCard
              label="Available models"
              value={models.data ? models.data.length : null}
              hint={models.isError ? 'Model service unreachable' : 'Local & cloud providers'}
              icon={Cpu}
              href={ROUTES.adminSystem}
            />
            <MetricCard
              label="Active plugins"
              value={activePlugins !== null ? `${activePlugins} / ${totalPlugins}` : null}
              hint={
                plugins.data?.unreachable.length
                  ? `${plugins.data.unreachable.length} service unreachable`
                  : 'Across services'
              }
              icon={Plug}
              href={ROUTES.adminSystem}
            />
            <MetricCard
              label="System health"
              value={overall ? STATUS[overall].label : null}
              hint={overall ? serviceSummary(checks.map((c) => c.status)) : 'Checking…'}
              icon={Activity}
              href={ROUTES.adminSystem}
            />
          </>
        ) : (
          Array.from({ length: 8 }, (_, i) => (
            <Skeleton key={i} className="h-[7.25rem] rounded-2xl" />
          ))
        )}
      </dl>

      {/* Quick actions */}
      <div className="flex flex-wrap items-center gap-2">
        <span className="mr-1 text-xs font-medium text-muted-foreground">Quick actions</span>
        <Button asChild variant="outline" size="sm" className="h-8 gap-1.5 rounded-lg text-xs">
          <Link href={ROUTES.adminDocuments}>
            <FileUp className="size-3.5" aria-hidden="true" />
            Upload documents
          </Link>
        </Button>
        <Button asChild variant="outline" size="sm" className="h-8 gap-1.5 rounded-lg text-xs">
          <Link href={ROUTES.adminUsers}>
            <UserPlus className="size-3.5" aria-hidden="true" />
            Manage access
          </Link>
        </Button>
        <Button asChild variant="outline" size="sm" className="h-8 gap-1.5 rounded-lg text-xs">
          <Link href={ROUTES.adminObservability}>
            <BarChart3 className="size-3.5" aria-hidden="true" />
            Observability
          </Link>
        </Button>
        <Button asChild variant="outline" size="sm" className="h-8 gap-1.5 rounded-lg text-xs">
          <Link href={ROUTES.adminSystem}>
            <Activity className="size-3.5" aria-hidden="true" />
            System health
          </Link>
        </Button>
      </div>

      {/* Activity chart + Services health */}
      <div className="grid gap-6 lg:grid-cols-3">
        <Panel
          title="Questions per day"
          description={
            overview.data
              ? `${questions.toLocaleString('en-US')} total in the last 14 days`
              : 'The last 14 days'
          }
          actions={<SectionLink href={ROUTES.adminObservability}>Usage analytics</SectionLink>}
          className="lg:col-span-2"
        >
          <div className="px-5 pb-4 pt-6">
            {overview.data ? (
              <ActivityChart days={overview.data.activity} />
            ) : (
              <Skeleton className="h-[11.5rem] w-full rounded-xl" />
            )}
          </div>
        </Panel>

        <Panel
          title="Service status"
          description={
            health.data
              ? `Updated ${formatDistanceToNow(new Date(health.data.checkedAt), { addSuffix: true })}`
              : 'Checks every 30s'
          }
          actions={<SectionLink href={ROUTES.adminSystem}>Details</SectionLink>}
        >
          {health.isError ? (
            <div className="p-4">
              <ErrorBanner
                title="Checks failed"
                message={health.error.message}
                onRetry={() => void health.refetch()}
              />
            </div>
          ) : (
            <ul className="divide-y divide-border/60">
              {(checks.length ? checks : Array.from({ length: 5 }, () => null)).map((check, i) =>
                check ? (
                  <li key={check.name} className="flex items-center justify-between gap-3 px-5 py-2.5">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-foreground">{check.name}</p>
                      <p className="truncate text-[11px] text-muted-foreground">{check.detail}</p>
                    </div>
                    <StatusLabel status={check.status} />
                  </li>
                ) : (
                  <li key={i} className="px-5 py-3">
                    <Skeleton className="h-4 w-full" />
                  </li>
                ),
              )}
            </ul>
          )}
        </Panel>
      </div>

      {/* Model distribution + Newest accounts */}
      <div className="grid gap-6 lg:grid-cols-3">
        <Panel
          title="Model distribution"
          description="Share of messages across active models"
          className="lg:col-span-2"
        >
          {overview.data ? (
            modelTotals.length > 0 ? (
              <ul className="divide-y divide-border/60">
                {modelTotals.slice(0, 8).map((row) => {
                  const pct =
                    totalModelMessages > 0 ? Math.round((row.messages / totalModelMessages) * 100) : 0
                  return (
                    <li key={row.model} className="space-y-1.5 px-5 py-3">
                      <div className="flex items-center justify-between gap-3 text-sm">
                        <span className="truncate font-mono text-xs font-medium text-foreground">
                          {row.model}
                        </span>
                        <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                          {row.messages.toLocaleString('en-US')} msgs · {row.chats} chat
                          {row.chats === 1 ? '' : 's'} · {pct}%
                        </span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                        <div
                          className="h-full rounded-full bg-primary transition-all duration-300"
                          style={{ width: `${Math.max(pct, row.messages > 0 ? 2 : 0)}%` }}
                        />
                      </div>
                    </li>
                  )
                })}
              </ul>
            ) : (
              <EmptyState
                icon={Cpu}
                title="No model activity yet"
                description="Start a conversation to see model usage distribution here."
                className="py-10"
              />
            )
          ) : (
            <div className="space-y-3 p-5">
              {Array.from({ length: 3 }, (_, i) => (
                <Skeleton key={i} className="h-8 w-full" />
              ))}
            </div>
          )}
        </Panel>

        <Panel
          title="Newest accounts"
          actions={<SectionLink href={ROUTES.adminUsers}>All users</SectionLink>}
        >
          <ul className="divide-y divide-border/60">
            {overview.data
              ? overview.data.recentUsers.length > 0
                ? overview.data.recentUsers.map((user) => (
                    <li key={user.id} className="flex items-center justify-between gap-3 px-5 py-3">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium text-foreground">
                          {user.name ?? user.email}
                        </p>
                        {user.name && (
                          <p className="truncate text-[11px] text-muted-foreground">{user.email}</p>
                        )}
                        <p className="text-[11px] text-muted-foreground/80">
                          Joined {formatDistanceToNow(new Date(user.createdAt), { addSuffix: true })}
                        </p>
                      </div>
                      <Badge variant="secondary" className="shrink-0 capitalize font-normal">
                        {user.role}
                      </Badge>
                    </li>
                  ))
                : (
                  <li>
                    <EmptyState icon={Users} title="No accounts yet" className="py-10" />
                  </li>
                )
              : Array.from({ length: 3 }, (_, i) => (
                  <li key={i} className="px-5 py-3">
                    <Skeleton className="h-4 w-2/3" />
                  </li>
                ))}
          </ul>
        </Panel>
      </div>

      {/* Detailed usage table */}
      <Panel
        title="Usage by user and model"
        description="Chats and messages per account and model, top 50 heaviest first"
      >
        {overview.data ? (
          overview.data.usage.length ? (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <caption className="sr-only">Usage by user and model</caption>
                <thead className={TABLE_HEAD_CLASS}>
                  <tr>
                    <th scope="col" className={TABLE_TH_CLASS}>User</th>
                    <th scope="col" className={TABLE_TH_CLASS}>Model</th>
                    <th scope="col" className={`${TABLE_TH_CLASS} text-right`}>Chats</th>
                    <th scope="col" className={`${TABLE_TH_CLASS} text-right`}>Messages</th>
                  </tr>
                </thead>
                <tbody className={TABLE_BODY_CLASS}>
                  {overview.data.usage.map((row) => (
                    <tr key={`${row.userId}:${row.model}`} className={TABLE_TR_CLASS}>
                      <th scope="row" className={`${TABLE_TD_CLASS} max-w-[18rem] font-medium`}>
                        <span className="block truncate text-foreground">{row.user}</span>
                        <span className="block truncate text-xs font-normal text-muted-foreground">
                          {row.email}
                        </span>
                      </th>
                      <td className={`${TABLE_TD_CLASS} whitespace-nowrap`}>
                        <span className="rounded-md border border-border/70 bg-muted/50 px-2 py-0.5 font-mono text-xs text-muted-foreground">
                          {row.model}
                        </span>
                      </td>
                      <td className={`${TABLE_TD_CLASS} text-right tabular-nums text-foreground`}>
                        {row.chats.toLocaleString('en-US')}
                      </td>
                      <td className={`${TABLE_TD_CLASS} text-right tabular-nums text-foreground`}>
                        {row.messages.toLocaleString('en-US')}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <EmptyState
              icon={MessagesSquare}
              title="No chat usage yet"
              description="Usage metrics appear here automatically once users begin chatting."
              className="py-10"
            />
          )
        ) : (
          <div className="space-y-3 p-5">
            {Array.from({ length: 3 }, (_, i) => (
              <Skeleton key={i} className="h-10 w-full" />
            ))}
          </div>
        )}
      </Panel>
    </div>
  )
}
