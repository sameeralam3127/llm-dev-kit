'use client'

import { format, parseISO } from 'date-fns'

import { formatMs, formatTokens } from '@/components/admin/observability/format'
import { FlagBadges, ratingIcon } from '@/components/admin/observability/flag-badges'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import { useObsRequest } from '@/hooks/use-admin'
import type { RequestDetail } from '@/types/observability'

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-1.5">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{title}</h3>
      {children}
    </section>
  )
}

/** First token against the whole answer, on one bar. */
function TimingBar({ firstTokenMs, latencyMs }: { firstTokenMs: number | null; latencyMs: number | null }) {
  if (latencyMs === null) return <p className="text-sm text-muted-foreground">Not recorded.</p>
  const first = firstTokenMs === null ? 0 : Math.min(100, (firstTokenMs / Math.max(latencyMs, 1)) * 100)
  return (
    <div className="space-y-1.5">
      <div className="flex h-2.5 overflow-hidden rounded-full bg-secondary" aria-hidden="true">
        <span className="bg-muted-foreground/40" style={{ width: `${first}%` }} />
        <span className="flex-1" style={{ backgroundColor: 'hsl(var(--chart-1))' }} />
      </div>
      <p className="text-xs tabular-nums text-muted-foreground">
        First token {formatMs(firstTokenMs)} · total {formatMs(latencyMs)}
      </p>
    </div>
  )
}

function Detail({ detail }: { detail: RequestDetail }) {
  return (
    <div className="space-y-5">
      <dl className="grid grid-cols-2 gap-3 text-sm">
        <div>
          <dt className="text-xs text-muted-foreground">User</dt>
          <dd>{detail.user.name ?? detail.user.email}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Model</dt>
          <dd className="font-mono text-xs">{detail.model ?? '—'}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Tokens in / out</dt>
          <dd className="tabular-nums">
            {formatTokens(detail.promptTokens)} / {formatTokens(detail.completionTokens)}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Rating</dt>
          <dd>{ratingIcon(detail.rating) || '—'}</dd>
        </div>
      </dl>

      {detail.flags.length > 0 && <FlagBadges flags={detail.flags} />}

      <Section title="Timing">
        <TimingBar firstTokenMs={detail.firstTokenMs} latencyMs={detail.latencyMs} />
      </Section>

      {detail.comment && (
        <Section title="Feedback comment">
          <p className="whitespace-pre-wrap rounded-md border bg-muted/40 p-3 text-sm">{detail.comment}</p>
        </Section>
      )}

      <Section title="Question">
        <p className="whitespace-pre-wrap text-sm">{detail.question ?? '—'}</p>
      </Section>

      <Section title="Answer">
        <p className="whitespace-pre-wrap text-sm">{detail.answer || '—'}</p>
      </Section>

      <Section title={`Sources (${detail.sources.length})`}>
        {detail.sources.length === 0 ? (
          <p className="text-sm text-muted-foreground">None.</p>
        ) : (
          <ol className="space-y-2">
            {detail.sources.map((source) => (
              <li key={source.index} className="rounded-md border p-2.5 text-sm">
                <p className="text-xs font-medium">
                  [{source.index}] {source.title ?? 'Untitled'}
                  {source.page !== null && <span className="text-muted-foreground"> · page {source.page}</span>}
                </p>
                <p className="mt-1 text-xs text-muted-foreground">{source.snippet}</p>
              </li>
            ))}
          </ol>
        )}
      </Section>
    </div>
  )
}

/** One answer in full. Opening it is recorded in the audit log. */
export function RequestSheet({ id, onClose }: { id: string | null; onClose: () => void }) {
  const request = useObsRequest(id)
  const detail = request.data

  return (
    <Sheet open={id !== null} onOpenChange={(open) => !open && onClose()}>
      <SheetContent side="right" className="w-full overflow-y-auto p-6 sm:max-w-xl">
        <div className="space-y-1 pr-8">
          <SheetTitle>Answer</SheetTitle>
          <SheetDescription>
            {detail ? format(parseISO(detail.createdAt), 'EEEE d MMMM yyyy, HH:mm') : 'Loading…'} · Viewing this answer is
            recorded in the audit log.
          </SheetDescription>
        </div>
        <div className="mt-6">
          {request.isError ? (
            <p role="alert" className="text-sm text-destructive">
              Could not load this answer: {request.error?.message}
            </p>
          ) : detail ? (
            <Detail detail={detail} />
          ) : (
            <div className="space-y-2">
              <Skeleton className="h-4 w-2/3" />
              <Skeleton className="h-24" />
            </div>
          )}
        </div>
      </SheetContent>
    </Sheet>
  )
}
