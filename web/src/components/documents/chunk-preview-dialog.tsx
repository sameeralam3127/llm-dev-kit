'use client'

import { ChevronLeft, ChevronRight, FileText } from 'lucide-react'
import * as React from 'react'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Skeleton } from '@/components/ui/skeleton'
import { useDocumentChunks } from '@/hooks/use-documents'
import { plural } from '@/lib/utils'

const PAGE_SIZE = 50

interface ChunkPreviewDialogProps {
  document: { id: string; title: string } | null
  workspaceId?: string | null
  admin?: boolean
  onOpenChange: (open: boolean) => void
}

export function ChunkPreviewDialog({
  document,
  workspaceId = null,
  admin = false,
  onOpenChange,
}: ChunkPreviewDialogProps) {
  const [offset, setOffset] = React.useState(0)

  React.useEffect(() => {
    setOffset(0)
  }, [document?.id])

  const query = useDocumentChunks({
    documentId: document?.id ?? null,
    workspaceId,
    limit: PAGE_SIZE,
    offset,
    admin,
  })

  const data = query.data
  const total = data?.total ?? 0
  const start = total === 0 ? 0 : offset + 1
  const end = Math.min(total, offset + (data?.chunks.length ?? 0))
  const hasPrev = offset > 0
  const hasNext = offset + PAGE_SIZE < total

  return (
    <Dialog open={document !== null} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[85vh] max-w-3xl flex-col gap-0 p-0">
        <DialogHeader className="border-b px-6 py-4">
          <DialogTitle className="flex items-center gap-2 pr-6 text-base">
            <FileText className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            <span className="truncate">{document?.title ?? 'Document chunks'}</span>
          </DialogTitle>
          <DialogDescription>
            {data
              ? `${plural(total, 'indexed chunk')} stored for retrieval${total > 0 ? ` · showing ${start}–${end}` : ''}.`
              : 'Inspecting stored passages for this document.'}
          </DialogDescription>
        </DialogHeader>

        <ScrollArea className="flex-1 px-6 py-4">
          {query.isLoading ? (
            <div className="space-y-3">
              {Array.from({ length: 4 }).map((_, index) => (
                <Skeleton key={index} className="h-24 w-full rounded-lg" />
              ))}
            </div>
          ) : query.isError ? (
            <p role="alert" className="text-sm text-destructive">
              Could not load chunks: {query.error.message}
            </p>
          ) : !data || data.chunks.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">
              No chunks indexed for this document yet.
            </p>
          ) : (
            <ol className="space-y-3">
              {data.chunks.map((chunk) => (
                <li key={chunk.id} className="rounded-lg border bg-card p-3">
                  <div className="mb-2 flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs font-semibold text-primary">
                      #{chunk.ord}
                    </span>
                    {chunk.page !== null && (
                      <Badge variant="secondary" className="px-1.5 py-0 text-[11px] font-normal">
                        page {chunk.page}
                      </Badge>
                    )}
                    {chunk.embedModel && (
                      <Badge
                        variant="outline"
                        className="ml-auto px-1.5 py-0 font-mono text-[10px] font-normal text-muted-foreground"
                      >
                        {chunk.embedModel}
                      </Badge>
                    )}
                  </div>
                  <p className="whitespace-pre-wrap break-words text-[0.8125rem] leading-relaxed text-foreground/90">
                    {chunk.text}
                  </p>
                </li>
              ))}
            </ol>
          )}
        </ScrollArea>

        <div className="flex items-center justify-between border-t px-6 py-3">
          <span className="text-xs tabular-nums text-muted-foreground">
            {total > 0 ? `Showing ${start}–${end} of ${total}` : '0 chunks'}
          </span>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={!hasPrev || query.isFetching}
              onClick={() => setOffset((current) => Math.max(0, current - PAGE_SIZE))}
            >
              <ChevronLeft className="size-3.5" />
              Previous
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={!hasNext || query.isFetching}
              onClick={() => setOffset((current) => current + PAGE_SIZE)}
            >
              Next
              <ChevronRight className="size-3.5" />
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
