'use client'

import * as React from 'react'

import { Panel } from '@/components/admin/page-header'
import { DayChart } from '@/components/admin/observability/day-chart'
import { formatMs, formatPercent, formatTokens } from '@/components/admin/observability/format'
import { RangeToggle } from '@/components/admin/observability/range-toggle'
import { Skeleton } from '@/components/ui/skeleton'
import { useIngestionJobs, useObsUsage } from '@/hooks/use-admin'
import { percentile } from '@/lib/observability/stats'
import type { ObsRange, ObsUsage } from '@/types/observability'

function Stat({ label, value, hint }: { label: string; value: string; hint?: string | undefined }) {
  return (
    <div className="rounded-lg border bg-card p-4">
      <dt className="text-xs font-medium text-muted-foreground">{label}</dt>
      <dd className="mt-1.5 text-2xl font-semibold tabular-nums tracking-tight">{value}</dd>
      {hint && <dd className="mt-0.5 text-xs text-muted-foreground">{hint}</dd>}
    </div>
  )
}

/** Token totals are only meaningful when some backend reported them. */
function tokensOrDash(usage: ObsUsage, n: number): string {
  return usage.tokens.reported === 0 ? '—' : formatTokens(n)
}

function Tiles({ usage }: { usage: ObsUsage }) {
  const partial = usage.tokens.reported < usage.answers
  const split = `${formatTokens(usage.tokens.prompt)} in · ${formatTokens(usage.tokens.completion)} out`
  const tokensHint = partial ? `${split} · ${usage.tokens.reported} of ${usage.answers} answers reported` : split
  return (
    <dl className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
      <Stat label="Answers" value={usage.answers.toLocaleString('en-US')} />
      <Stat
        label="Tokens"
        value={tokensOrDash(usage, usage.tokens.prompt + usage.tokens.completion)}
        hint={usage.tokens.reported === 0 ? 'Not reported by the model backend' : tokensHint}
      />
      <Stat label="Latency p95" value={formatMs(usage.latency.p95)} hint={`p50 ${formatMs(usage.latency.p50)}`} />
      <Stat label="First token p95" value={formatMs(usage.firstToken.p95)} />
      <Stat label="Error rate" value={formatPercent(usage.errorRate)} />
      <Stat label="Feedback" value={`${usage.feedback.up} / ${usage.feedback.down}`} hint="good / bad" />
    </dl>
  )
}

function Table({ caption, head, children }: { caption: string; head: string[]; children: React.ReactNode }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead className="border-b text-xs text-muted-foreground">
          <tr>
            {head.map((h, i) => (
              <th key={h} scope="col" className={`px-4 py-2.5 font-medium ${i > 0 ? 'text-right' : ''}`}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y">{children}</tbody>
      </table>
    </div>
  )
}

const cell = 'px-4 py-2.5 text-right tabular-nums'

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
    <Panel title="Document uploads" description="Recent uploads made from this console.">
      <dl className="grid grid-cols-3 divide-x">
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
          <p className="text-xs text-muted-foreground">Showing the most recent 50,000 answers in this period.</p>
        )}
      </div>

      {usage.isError ? (
        <p role="alert" className="text-sm text-destructive">
          Could not load usage: {usage.error.message}
        </p>
      ) : !data ? (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
          {Array.from({ length: 6 }, (_, i) => (
            <Skeleton key={i} className="h-24" />
          ))}
        </div>
      ) : data.answers === 0 ? (
        <Panel>
          <p className="px-4 py-6 text-sm text-muted-foreground">No answers in this period.</p>
        </Panel>
      ) : (
        <>
          <Tiles usage={data} />

          <div className="grid gap-6 lg:grid-cols-2">
            <Panel title="Answers per day">
              <div className="p-4 pt-6">
                <DayChart
                  caption="Answers per day"
                  days={data.days.map((d) => ({ date: d.date, value: d.answers }))}
                  formatValue={(v) => `${v ?? 0} answers`}
                />
              </div>
            </Panel>
            <Panel title="p95 latency per day">
              <div className="p-4 pt-6">
                <DayChart
                  caption="p95 latency per day"
                  days={data.days.map((d) => ({ date: d.date, value: d.p95LatencyMs }))}
                  formatValue={formatMs}
                />
              </div>
            </Panel>
          </div>

          <Panel title="By model" description="Answers, tokens, speed and problems per model.">
            <Table caption="Usage by model" head={['Model', 'Answers', 'Tokens', 'p95 latency', 'Errors', '👎']}>
              {data.models.map((m) => (
                <tr key={m.model}>
                  <td className="px-4 py-2.5 font-mono text-xs">{m.model}</td>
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
                  <tr key={u.userId}>
                    <td className="px-4 py-2.5">
                      <div className="font-medium">{u.name ?? u.email}</div>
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
