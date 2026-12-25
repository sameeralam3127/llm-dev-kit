'use client'

import { BookOpen, ChevronRight, FileText } from 'lucide-react'
import * as React from 'react'

import { cn } from '@/lib/utils'
import type { MessageSource } from '@/types/chat'

interface MessageSourcesProps {
  sources: MessageSource[]
  /** Prefix for each row's id; inline [n] markers link to `${idPrefix}-n`. */
  idPrefix: string
  open: boolean
  onOpenChange: (open: boolean) => void
  /** The row a marker just pointed at; highlighted briefly. */
  active: number | null
}

/**
 * The passages an answer was built from, set like a report's footnotes: a
 * numbered list under a hairline rule, each entry naming its document and
 * quoting the passage. Closed by default so the answer reads first; an inline
 * marker opens it at the right row.
 */
export function MessageSources({
  sources,
  idPrefix,
  open,
  onOpenChange,
  active,
}: MessageSourcesProps) {
  const listId = `${idPrefix}-list`
  const documents = new Set(sources.map((source) => source.title).filter(Boolean)).size

  return (
    <section className="mt-4" aria-label="Sources">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => onOpenChange(!open)}
        className="group/sources inline-flex items-center gap-1.5 rounded-full border border-border/80 bg-card/70 px-3 py-1 text-xs font-medium text-muted-foreground shadow-sm backdrop-blur-sm transition-all hover:border-primary/35 hover:bg-card hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <BookOpen className="size-3.5 text-primary/80" aria-hidden="true" />
        {summary(sources.length, documents)}
        <ChevronRight
          className={cn('size-3.5 opacity-70 transition-transform motion-reduce:transition-none', open && 'rotate-90')}
          aria-hidden="true"
        />
      </button>

      {open && (
        <ol id={listId} className="mt-2.5 animate-rise-in space-y-2 border-l border-border/70 pl-4">
          {sources.map((source) => (
            <SourceRow
              key={source.index}
              source={source}
              id={`${idPrefix}-${source.index}`}
              highlighted={active === source.index}
            />
          ))}
        </ol>
      )}
    </section>
  )
}

function summary(passages: number, documents: number): string {
  const p = `${passages} ${passages === 1 ? 'passage' : 'passages'}`
  if (documents > 1) return `Answered from ${p} in ${documents} documents`
  return `Answered from ${p}`
}

function SourceRow({
  source,
  id,
  highlighted,
}: {
  source: MessageSource
  id: string
  highlighted: boolean
}) {
  const [expanded, setExpanded] = React.useState(false)
  const ref = React.useRef<HTMLLIElement>(null)

  // Arriving from a marker: bring the row into view and give it focus, so
  // keyboard and screen-reader users land where sighted users look.
  React.useEffect(() => {
    if (!highlighted) return
    const row = ref.current
    if (!row) return
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    row.scrollIntoView({ block: 'nearest', behavior: reduce ? 'auto' : 'smooth' })
    row.focus({ preventScroll: true })
  }, [highlighted])

  const long = source.snippet.length > 220

  return (
    <li
      ref={ref}
      id={id}
      tabIndex={-1}
      data-active={highlighted || undefined}
      className="source-row relative -ml-4 grid grid-cols-[1.75rem_1fr] gap-x-2 rounded-xl border border-border/60 bg-card/55 py-2.5 pl-3.5 pr-3 outline-none backdrop-blur-sm"
    >
      <span className="mt-0.5 inline-flex size-5 items-center justify-center rounded-md border border-primary/25 bg-primary/10 text-[11px] font-semibold tabular-nums text-primary">
        {source.index}
      </span>

      <div className="min-w-0">
        {(source.title || source.page !== null) && (
          <p className="flex min-w-0 items-center gap-2 text-[0.8125rem] font-medium leading-5">
            <FileText className="size-3.5 shrink-0 text-muted-foreground/80" aria-hidden="true" />
            <span className="truncate">{source.title || 'Document'}</span>
            {source.page !== null && (
              <span className="shrink-0 rounded-md border border-border/70 bg-muted/60 px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                p. {source.page}
              </span>
            )}
          </p>
        )}

        <blockquote
          className={cn(
            'text-[0.8125rem] leading-6 text-muted-foreground',
            (source.title || source.page !== null) && 'mt-0.5',
            !expanded && long && 'line-clamp-2',
          )}
        >
          {source.snippet}
        </blockquote>

        {long && (
          <button
            type="button"
            onClick={() => setExpanded((value) => !value)}
            className="mt-0.5 rounded text-xs font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {expanded ? 'Show less' : 'Show full passage'}
          </button>
        )}
      </div>
    </li>
  )
}
