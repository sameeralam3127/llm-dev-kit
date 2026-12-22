'use client'

import { CheckCircle2, Loader2, XCircle } from 'lucide-react'

import { Badge } from '@/components/ui/badge'
import {
  DOCUMENT_STAGE_LABELS,
  PIPELINE_STAGES,
  chunkerShortLabel,
  stageIndex,
  stageProgressPercent,
} from '@/lib/document-format'
import { cn } from '@/lib/utils'
import type { TeamDocumentDTO } from '@/types/admin'

export function ChunkerBadge({ chunker }: { chunker?: TeamDocumentDTO['chunker'] }) {
  return (
    <Badge variant="outline" className="px-1.5 py-0 text-[10px] font-normal text-muted-foreground">
      {chunkerShortLabel(chunker)}
    </Badge>
  )
}

export function DocumentStageProgress({ doc }: { doc: TeamDocumentDTO }) {
  const stage =
    doc.stage ??
    (doc.status === 'ready'
      ? 'ready'
      : doc.status === 'failed'
        ? 'failed'
        : doc.status === 'indexing'
          ? 'parse'
          : 'queued')
  const isInFlight = doc.status === 'pending' || doc.status === 'indexing'
  const isReady = doc.status === 'ready'
  const isFailed = doc.status === 'failed'
  const percent = stageProgressPercent(doc)
  const currentStep = stageIndex(stage)
  const hasEmbedProgress = stage === 'embed' && (doc.progressTotal ?? 0) > 0

  return (
    <div className="min-w-[10.5rem] space-y-1.5">
      <div className="flex items-center gap-1.5">
        <Badge
          variant={isFailed ? 'destructive' : isReady ? 'outline' : 'secondary'}
          className="gap-1 font-normal"
        >
          {isInFlight && <Loader2 className="size-3 animate-spin" aria-hidden="true" />}
          {isReady && <CheckCircle2 className="size-3 text-emerald-600" aria-hidden="true" />}
          {isFailed && <XCircle className="size-3" aria-hidden="true" />}
          {DOCUMENT_STAGE_LABELS[stage]}
        </Badge>
        {hasEmbedProgress && (
          <span className="text-[11px] tabular-nums text-muted-foreground">
            {doc.progressCurrent ?? 0}/{doc.progressTotal}
          </span>
        )}
      </div>

      {isInFlight && (
        <div className="space-y-1">
          <div
            className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
            role="progressbar"
            aria-valuenow={percent}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label={`${doc.title}: ${DOCUMENT_STAGE_LABELS[stage]}`}
          >
            <div
              className="h-full rounded-full bg-primary transition-[width] duration-300"
              style={{ width: `${percent}%` }}
            />
          </div>
          <ol
            className="flex flex-wrap items-center gap-x-1 text-[10px] leading-tight text-muted-foreground"
            aria-hidden="true"
          >
            {PIPELINE_STAGES.map((step, index) => {
              const done = index < currentStep
              const active = index === currentStep
              return (
                <li key={step} className="inline-flex items-center gap-1">
                  {index > 0 && <span className="opacity-40">→</span>}
                  <span
                    className={cn(
                      active && 'font-medium text-foreground',
                      done && 'text-emerald-600 dark:text-emerald-400',
                    )}
                  >
                    {step}
                  </span>
                </li>
              )
            })}
          </ol>
        </div>
      )}
    </div>
  )
}
