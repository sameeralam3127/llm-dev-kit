'use client'

import { formatDistanceToNow } from 'date-fns'
import { Loader2, Trash2 } from 'lucide-react'
import * as React from 'react'

import { Panel } from '@/components/admin/page-header'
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
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useRemoveDocument } from '@/hooks/use-admin'
import { TEAM_DOCUMENT_STATUS_LABELS } from '@/lib/admin-format'
import type { TeamDocumentDTO, TeamDocumentStatus } from '@/types/admin'

const VARIANT: Record<TeamDocumentStatus, 'outline' | 'secondary' | 'destructive'> = {
  ready: 'outline',
  pending: 'secondary',
  indexing: 'secondary',
  failed: 'destructive',
}

/**
 * The team workspace's documents in core-api (the lite profile), whoever
 * uploaded them and however: the console, the API or a script. The list
 * refreshes by itself while any of them is still being indexed.
 */
export function TeamDocumentsPanel({ documents }: { documents: TeamDocumentDTO[] | null }) {
  const remove = useRemoveDocument()
  const [confirming, setConfirming] = React.useState<TeamDocumentDTO | null>(null)
  const removingId = remove.isPending ? remove.variables?.id : undefined

  return (
    <Panel
      title="In the workspace"
      description="Everything in the shared team workspace, newest first. Each file is indexed in the background after upload."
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
                  <th scope="row" className="max-w-[22rem] px-4 py-2.5 font-medium">
                    <span className="block truncate">{doc.title}</span>
                    {doc.error && (
                      <span className="mt-0.5 block text-xs font-normal text-destructive">{doc.error}</span>
                    )}
                  </th>
                  <td className="px-4 py-2.5">
                    <Badge variant={VARIANT[doc.status]} className="gap-1 font-normal">
                      {(doc.status === 'pending' || doc.status === 'indexing') && (
                        <Loader2 className="size-3 animate-spin" aria-hidden="true" />
                      )}
                      {TEAM_DOCUMENT_STATUS_LABELS[doc.status]}
                    </Badge>
                  </td>
                  <td className="px-4 py-2.5 text-right tabular-nums">
                    {doc.status === 'ready' ? doc.chunks : '—'}
                  </td>
                  <td className="whitespace-nowrap px-4 py-2.5 text-muted-foreground">
                    {formatDistanceToNow(new Date(doc.createdAt), { addSuffix: true })}
                  </td>
                  <td className="px-2 py-1.5 text-right">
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
