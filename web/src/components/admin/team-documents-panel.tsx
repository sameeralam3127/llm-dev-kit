'use client'

import { useQueryClient } from '@tanstack/react-query'
import { formatDistanceToNow } from 'date-fns'
import { Eye, Loader2, Trash2 } from 'lucide-react'
import * as React from 'react'

import { Panel } from '@/components/admin/page-header'
import { ChunkPreviewDialog } from '@/components/documents/chunk-preview-dialog'
import { ChunkerBadge, DocumentStageProgress } from '@/components/documents/document-stage-progress'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { useRemoveDocument } from '@/hooks/use-admin'
import { useDocumentEvents } from '@/hooks/use-documents'
import { queryKeys } from '@/lib/api-client'
import type { DocumentStats, TeamDocumentDTO } from '@/types/admin'

/**
 * The team workspace's documents in core-api (the lite profile), whoever
 * uploaded them and however: the console, the API or a script. Subscribes to
 * live SSE progress updates and falls back to polling automatically.
 */
export function TeamDocumentsPanel({ documents }: { documents: TeamDocumentDTO[] | null }) {
  const queryClient = useQueryClient()
  const remove = useRemoveDocument()
  const [confirming, setConfirming] = React.useState<TeamDocumentDTO | null>(null)
  const [previewDoc, setPreviewDoc] = React.useState<{ id: string; title: string } | null>(null)
  const removingId = remove.isPending ? remove.variables?.id : undefined

  const onDocuments = React.useCallback(
    (nextDocs: TeamDocumentDTO[]) => {
      queryClient.setQueryData<DocumentStats>(queryKeys.adminDocuments(), (current) => {
        if (!current || current.backend !== 'core') return current
        const readyChunks = nextDocs
          .filter((d) => d.status === 'ready')
          .reduce((sum, d) => sum + d.chunks, 0)
        return {
          ...current,
          index: { status: 'connected', chunks: readyChunks },
          documents: nextDocs,
        }
      })
    },
    [queryClient],
  )

  useDocumentEvents({
    url: '/api/admin/documents/events',
    enabled: documents !== null,
    onDocuments,
  })

  return (
    <Panel
      title="In the workspace"
      description="Everything in the shared team workspace, newest first. Each file is indexed in the background with live progress."
    >
      {documents === null ? (
        <p role="alert" className="px-4 py-3 text-sm text-destructive">
          Could not load documents: core-api is unreachable.
        </p>
      ) : documents.length === 0 ? (
        <p className="px-4 py-6 text-sm text-muted-foreground">No documents yet.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <caption className="sr-only">Documents in the team workspace</caption>
            <thead className="border-b text-xs text-muted-foreground">
              <tr>
                <th scope="col" className="px-4 py-2.5 font-medium">Document</th>
                <th scope="col" className="px-4 py-2.5 font-medium">Chunker</th>
                <th scope="col" className="px-4 py-2.5 font-medium">Status</th>
                <th scope="col" className="px-4 py-2.5 text-right font-medium">Chunks</th>
                <th scope="col" className="px-4 py-2.5 font-medium">Uploaded</th>
                <th scope="col" className="px-4 py-2.5">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {documents.map((doc) => (
                <tr key={doc.id}>
                  <th scope="row" className="max-w-[20rem] px-4 py-2.5 font-medium">
                    <span className="block truncate">{doc.title}</span>
                    {doc.error && (
                      <span className="mt-0.5 block text-xs font-normal text-destructive">{doc.error}</span>
                    )}
                  </th>
                  <td className="px-4 py-2.5">
                    <ChunkerBadge chunker={doc.chunker} />
                  </td>
                  <td className="px-4 py-2.5">
                    <DocumentStageProgress doc={doc} />
                  </td>
                  <td className="px-4 py-2.5 text-right tabular-nums">
                    {doc.status === 'ready' ? doc.chunks : '—'}
                  </td>
                  <td className="whitespace-nowrap px-4 py-2.5 text-muted-foreground">
                    {formatDistanceToNow(new Date(doc.createdAt), { addSuffix: true })}
                  </td>
                  <td className="whitespace-nowrap px-2 py-1.5 text-right">
                    <Button
                      variant="ghost"
                      size="icon"
                      className="size-8 text-muted-foreground hover:text-foreground"
                      aria-label={`Preview chunks for ${doc.title}`}
                      disabled={doc.status !== 'ready' || doc.chunks === 0}
                      onClick={() => setPreviewDoc({ id: doc.id, title: doc.title })}
                    >
                      <Eye />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="size-8 text-muted-foreground hover:text-destructive"
                      aria-label={`Remove ${doc.title}`}
                      disabled={removingId === doc.id}
                      onClick={() => setConfirming(doc)}
                    >
                      {removingId === doc.id ? <Loader2 className="animate-spin" /> : <Trash2 />}
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <ChunkPreviewDialog
        document={previewDoc}
        admin
        onOpenChange={(open) => !open && setPreviewDoc(null)}
      />

      <AlertDialog open={confirming !== null} onOpenChange={(open) => !open && setConfirming(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {confirming?.title}?</AlertDialogTitle>
            <AlertDialogDescription>
              Every passage indexed from it goes too, so no one&apos;s answers draw on it from now on.
              It cannot be undone; upload the file again to bring it back.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => {
                if (confirming) remove.mutate({ id: confirming.id, title: confirming.title })
              }}
            >
              Remove document
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Panel>
  )
}
