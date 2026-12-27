'use client'

import { format, parseISO } from 'date-fns'
import { ListTree, Loader2 } from 'lucide-react'
import * as React from 'react'

import {
  EmptyState,
  ErrorBanner,
  TABLE_BODY_CLASS,
  TABLE_HEAD_CLASS,
  TABLE_TD_CLASS,
  TABLE_TH_CLASS,
  TABLE_TR_CLASS,
} from '@/components/admin/admin-primitives'
import { Panel } from '@/components/admin/page-header'
import { FlagBadges, ratingIcon } from '@/components/admin/observability/flag-badges'
import { formatMs, formatTokens } from '@/components/admin/observability/format'
import { RangeToggle } from '@/components/admin/observability/range-toggle'
import { RequestSheet } from '@/components/admin/observability/request-sheet'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { useObsRequests, useObsUsage } from '@/hooks/use-admin'
import { ANSWER_FLAGS, type AnswerFlag, FLAG_LABELS } from '@/lib/observability/flags'
import type { FeedbackRating } from '@/types/chat'
import type { ObsRange, RequestFilter, RequestRow } from '@/types/observability'

const ALL = 'all'

function FilterSelect<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string
  value: T | undefined
  options: { value: T; label: string }[]
  onChange: (value: T | undefined) => void
}) {
  return (
    <Select value={value ?? ALL} onValueChange={(v) => onChange(v === ALL ? undefined : (v as T))}>
      <SelectTrigger className="h-8 w-40 text-xs" aria-label={label}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={ALL}>Any {label.toLowerCase()}</SelectItem>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

function Row({ row, onOpen }: { row: RequestRow; onOpen: (id: string) => void }) {
  const who = row.user.name ?? row.user.email
  return (
    <tr className={TABLE_TR_CLASS}>
      <td className={`${TABLE_TD_CLASS} whitespace-nowrap`}>
        <button
          type="button"
          onClick={() => onOpen(row.id)}
          aria-label={`Open answer from ${who}, ${format(parseISO(row.createdAt), 'd MMM HH:mm')}`}
          className="text-left font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {format(parseISO(row.createdAt), 'd MMM HH:mm')}
        </button>
      </td>
      <td className={TABLE_TD_CLASS}>{who}</td>
      <td className={`${TABLE_TD_CLASS} font-mono text-xs`}>
        {row.model ? (
          <span className="rounded border border-border/70 bg-muted/50 px-1.5 py-0.5">{row.model}</span>
        ) : (
          '—'
        )}
      </td>
      <td className={`${TABLE_TD_CLASS} whitespace-nowrap text-right tabular-nums`}>
        {formatTokens(row.promptTokens)} / {formatTokens(row.completionTokens)}
      </td>
      <td className={`${TABLE_TD_CLASS} text-right tabular-nums`}>{formatMs(row.latencyMs)}</td>
      <td className={`${TABLE_TD_CLASS} text-right tabular-nums`}>{formatMs(row.firstTokenMs)}</td>
      <td className={TABLE_TD_CLASS}>
        <FlagBadges flags={row.flags} />
      </td>
      <td className={`${TABLE_TD_CLASS} text-center`} aria-label={row.rating ? `Rated ${row.rating}` : 'Not rated'}>
        {ratingIcon(row.rating)}
      </td>
    </tr>
  )
}

/** Every answer, newest first; with `review`, only the ones rated down or flagged. */
export function RequestsPanel({ review = false }: { review?: boolean }) {
  const [range, setRange] = React.useState<ObsRange>('7d')
  const [model, setModel] = React.useState<string | undefined>()
  const [flag, setFlag] = React.useState<AnswerFlag | undefined>()
  const [rating, setRating] = React.useState<FeedbackRating | undefined>()
  const [openId, setOpenId] = React.useState<string | null>(null)

  const filter: Omit<RequestFilter, 'cursor'> = {
    range,
    ...(model ? { model } : {}),
    ...(flag ? { flag } : {}),
    ...(rating ? { rating } : {}),
    ...(review ? { review: true } : {}),
  }
  const requests = useObsRequests(filter)
  const models = useObsUsage(range).data?.models.map((m) => m.model) ?? []
  const rows = requests.data?.pages.flatMap((page) => page.rows) ?? []

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <RangeToggle value={range} onChange={setRange} />
        <FilterSelect label="Model" value={model} options={models.map((m) => ({ value: m, label: m }))} onChange={setModel} />
        <FilterSelect
          label="Flag"
          value={flag}
          options={ANSWER_FLAGS.map((f) => ({ value: f, label: FLAG_LABELS[f] }))}
          onChange={setFlag}
        />
        {!review && (
          <FilterSelect
            label="Rating"
            value={rating}
            options={[
              { value: 'up' as const, label: '👍 Good' },
              { value: 'down' as const, label: '👎 Bad' },
            ]}
            onChange={setRating}
          />
        )}
      </div>

      <Panel>
        {requests.isLoading ? (
          <div className="space-y-3 p-5">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-2/3" />
          </div>
        ) : requests.isError ? (
          <div className="p-5">
            <ErrorBanner
              title="Could not load answers"
              message={requests.error?.message ?? 'Request failed'}
              onRetry={() => void requests.refetch()}
            />
          </div>
        ) : rows.length === 0 ? (
          <EmptyState
            icon={ListTree}
            title={review ? 'Nothing to review in this period.' : 'No answers in this period.'}
            description={
              review
                ? 'Flagged or negatively rated answers will appear here.'
                : 'Try selecting a wider time range or clearing filters.'
            }
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <caption className="sr-only">{review ? 'Answers to review' : 'Answers'}</caption>
              <thead className={TABLE_HEAD_CLASS}>
                <tr>
                  <th scope="col" className={TABLE_TH_CLASS}>Time</th>
                  <th scope="col" className={TABLE_TH_CLASS}>User</th>
                  <th scope="col" className={TABLE_TH_CLASS}>Model</th>
                  <th scope="col" className={`${TABLE_TH_CLASS} text-right`}>Tokens in / out</th>
                  <th scope="col" className={`${TABLE_TH_CLASS} text-right`}>Latency</th>
                  <th scope="col" className={`${TABLE_TH_CLASS} text-right`}>First token</th>
                  <th scope="col" className={TABLE_TH_CLASS}>Flags</th>
                  <th scope="col" className={`${TABLE_TH_CLASS} text-center`}>Rating</th>
                </tr>
              </thead>
              <tbody className={TABLE_BODY_CLASS}>
                {rows.map((row) => (
                  <Row key={row.id} row={row} onOpen={setOpenId} />
                ))}
              </tbody>
            </table>
          </div>
        )}
        {requests.hasNextPage && (
          <div className="border-t p-3 text-center">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={requests.isFetchingNextPage}
              onClick={() => void requests.fetchNextPage()}
            >
              {requests.isFetchingNextPage && <Loader2 className="animate-spin" />}
              Load more
            </Button>
          </div>
        )}
      </Panel>

      <RequestSheet id={openId} onClose={() => setOpenId(null)} />
    </div>
  )
}
