'use client'

import { Activity, AlertTriangle, BarChart3, Clock, MessageSquare, ThumbsUp, Zap } from 'lucide-react'
import * as React from 'react'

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
import { DayChart } from '@/components/admin/observability/day-chart'
import { formatMs, formatPercent, formatTokens } from '@/components/admin/observability/format'
import { RangeToggle } from '@/components/admin/observability/range-toggle'
import { Panel } from '@/components/admin/page-header'
import { Skeleton } from '@/components/ui/skeleton'
import { useIngestionJobs, useObsUsage } from '@/hooks/use-admin'
import { percentile } from '@/lib/observability/stats'
import type { ObsRange, ObsUsage } from '@/types/observability'

/** Token totals are only meaningful when some backend reported them. */
function tokensOrDash(usage: ObsUsage, n: number): string {
  return usage.tokens.reported === 0 ? '—' : formatTokens(n)
}

function Tiles({ usage }: { usage: ObsUsage }) {
  const partial = usage.tokens.reported < usage.answers
  const split = `${formatTokens(usage.tokens.prompt)} in · ${formatTokens(usage.tokens.completion)} out`
  const tokensHint = partial
    ? `${split} · ${usage.tokens.reported} of ${usage.answers} reported`
    : split

  return (
    <dl className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
      <MetricCard
        label="Answers"
        value={usage.answers.toLocaleString('en-US')}
        icon={MessageSquare}
      />
      <MetricCard
        label="Tokens"
        value={tokensOrDash(usage, usage.tokens.prompt + usage.tokens.completion)}
        hint={usage.tokens.reported === 0 ? 'Not reported by backend' : tokensHint}
        icon={Zap}
      />
      <MetricCard
        label="Latency p95"
        value={formatMs(usage.latency.p95)}
        hint={`p50 ${formatMs(usage.latency.p50)}`}
        icon={Clock}
      />
      <MetricCard
        label="First token p95"
        value={formatMs(usage.firstToken.p95)}
        icon={Activity}
      />
      <MetricCard
        label="Error rate"
        value={formatPercent(usage.errorRate)}
        icon={AlertTriangle}
      />
      <MetricCard
        label="Feedback"
        value={`${usage.feedback.up} / ${usage.feedback.down}`}
        hint="positive / negative"
        icon={ThumbsUp}
      />
    </dl>
  )
}

function Table({ caption, head, children }: { caption: string; head: string[]; children: React.ReactNode }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead className={TABLE_HEAD_CLASS}>
          <tr>
            {head.map((h, i) => (
              <th key={h} scope="col" className={`${TABLE_TH_CLASS} ${i > 0 ? 'text-right' : ''}`}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className={TABLE_BODY_CLASS}>{children}</tbody>
      </table>
    </div>
  )
}

const cell = `${TABLE_TD_CLASS} text-right tabular-nums`

function IngestionCard() {
  const jobs = useIngestionJobs()
  const list = jobs.data ?? []
  if (jobs.isError || list.length === 0) return null
  const indexed = list.filter((j) => j.status === 'succeeded')
  const failed = list.filter((j) => j.status === 'failed' || j.status === 'interrupted').length
  const took = indexed
    .filter((j) => j.finishedAt)
    .map((j) => new Date(j.finishedAt!).getTime() - new Date(j.startedAt).getTime())
  return (
    <Panel title="Document uploads" description="Recent ingestion jobs from this console.">
      <dl className="grid grid-cols-3 divide-x divide-border/70">
        <div className="p-4">
          <dt className="text-xs text-muted-foreground">Indexed</dt>
          <dd className="mt-1 text-lg font-semibold tabular-nums">{indexed.length}</dd>
        </div>
        <div className="p-4">
          <dt className="text-xs text-muted-foreground">Failed</dt>
          <dd className="mt-1 text-lg font-semibold tabular-nums">{failed}</dd>
        </div>
        <div className="p-4">
          <dt className="text-xs text-muted-foreground">Median time</dt>
          <dd className="mt-1 text-lg font-semibold tabular-nums">{formatMs(percentile(took, 50))}</dd>
        </div>
      </dl>
    </Panel>
  )
}

export function UsagePanel() {
  const [range, setRange] = React.useState<ObsRange>('7d')
  const usage = useObsUsage(range)
  const data = usage.data

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <RangeToggle value={range} onChange={setRange} />
        {data?.capped && (
          <p className="text-xs text-muted-foreground">
            Showing the most recent 50,000 answers in this period.
          </p>
        )}
      </div>

      {usage.isError ? (
        <ErrorBanner
          title="Could not load usage"
          message={usage.error.message}
          onRetry={() => void usage.refetch()}
        />
      ) : !data ? (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
          {Array.from({ length: 6 }, (_, i) => (
            <Skeleton key={i} className="h-[7rem] rounded-2xl" />
          ))}
        </div>
      ) : data.answers === 0 ? (
        <Panel>
          <EmptyState
            icon={BarChart3}
            title="No answers in this period"
            description="Try selecting a wider time range or start a conversation."
          />
        </Panel>
      ) : (
        <>
          <Tiles usage={data} />

          <div className="grid gap-6 lg:grid-cols-2">
            <Panel title="Answers per day">
              <div className="p-5 pt-6">
                <DayChart
                  caption="Answers per day"
                  days={data.days.map((d) => ({ date: d.date, value: d.answers }))}
                  formatValue={(v) => `${v ?? 0} answers`}
                />
              </div>
            </Panel>
            <Panel title="p95 latency per day">
              <div className="p-5 pt-6">
                <DayChart
                  caption="p95 latency per day"
                  days={data.days.map((d) => ({ date: d.date, value: d.p95LatencyMs }))}
                  formatValue={formatMs}
                />
              </div>
            </Panel>
          </div>

          <Panel title="By model" description="Answers, tokens, speed, and errors per model.">
            <Table caption="Usage by model" head={['Model', 'Answers', 'Tokens', 'p95 latency', 'Errors', '👎']}>
              {data.models.map((m) => (
                <tr key={m.model} className={TABLE_TR_CLASS}>
                  <td className={`${TABLE_TD_CLASS} font-mono text-xs`}>
                    <span className="rounded border border-border/70 bg-muted/50 px-1.5 py-0.5">
                      {m.model}
                    </span>
                  </td>
                  <td className={cell}>{m.answers.toLocaleString('en-US')}</td>
                  <td className={cell}>{tokensOrDash(data, m.tokens)}</td>
                  <td className={cell}>{formatMs(m.p95LatencyMs)}</td>
                  <td className={cell}>{formatPercent(m.errorRate)}</td>
                  <td className={cell}>{m.down}</td>
                </tr>
              ))}
            </Table>
          </Panel>

          <div className="grid gap-6 lg:grid-cols-[2fr_1fr]">
            <Panel title="Top users" description="By tokens used in this period.">
              <Table caption="Top users by tokens" head={['User', 'Answers', 'Tokens']}>
                {data.users.map((u) => (
                  <tr key={u.userId} className={TABLE_TR_CLASS}>
                    <td className={TABLE_TD_CLASS}>
                      <div className="font-medium text-foreground">{u.name ?? u.email}</div>
                      {u.name && <div className="text-xs text-muted-foreground">{u.email}</div>}
                    </td>
                    <td className={cell}>{u.answers.toLocaleString('en-US')}</td>
                    <td className={cell}>{tokensOrDash(data, u.tokens)}</td>
                  </tr>
                ))}
              </Table>
            </Panel>
            <IngestionCard />
          </div>
        </>
      )}
    </div>
  )
}
