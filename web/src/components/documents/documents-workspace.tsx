'use client'

import { formatDistanceToNow } from 'date-fns'
import {
  CheckCircle2,
  Database,
  Eye,
  FileUp,
  FolderPlus,
  Loader2,
  Menu,
  Radio,
  Trash2,
  XCircle,
} from 'lucide-react'
import * as React from 'react'

import { ChunkPreviewDialog } from '@/components/documents/chunk-preview-dialog'
import { ChunkerSelect } from '@/components/documents/chunker-select'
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
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import {
  useCreateWorkspace,
  useRemoveWorkspaceDocument,
  useUploadWorkspaceDocument,
  useWorkspaceDocuments,
  useWorkspaceDocumentsEventSync,
  useWorkspaces,
} from '@/hooks/use-documents'
import { LIMITS } from '@/lib/constants'
import { cn, plural } from '@/lib/utils'
import {
  ALLOWED_DOCUMENT_ACCEPT,
  type DocumentChunker,
  isAllowedDocumentFile,
  slugifyWorkspaceName,
} from '@/lib/validations/documents'
import { useUiStore } from '@/stores/ui-store'
import type { TeamDocumentDTO } from '@/types/admin'
import type { WorkspaceDTO } from '@/types/documents'

interface QueuedFile {
  id: string
  file: File
  state: 'waiting' | 'uploading' | 'done' | 'failed'
  detail?: string
}

function NewWorkspaceDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onCreated: (workspace: WorkspaceDTO) => void
}) {
  const createWorkspace = useCreateWorkspace()
  const [name, setName] = React.useState('')
  const [slug, setSlug] = React.useState('')
  const [slugTouched, setSlugTouched] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)

  const effectiveSlug = slugTouched ? slug.trim() : slugifyWorkspaceName(name)

  const reset = () => {
    setName('')
    setSlug('')
    setSlugTouched(false)
    setError(null)
  }

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault()
    const trimmedName = name.trim()
    if (!trimmedName) {
      setError('Enter a workspace name')
      return
    }
    setError(null)
    createWorkspace.mutate(
      { name: trimmedName, ...(effectiveSlug ? { slug: effectiveSlug } : {}) },
      {
        onSuccess: (created) => {
          reset()
          onOpenChange(false)
          onCreated(created)
        },
        onError: (err) => setError((err as Error).message),
      },
    )
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) reset()
        onOpenChange(next)
      }}
    >
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>New workspace</DialogTitle>
          <DialogDescription>
            Keep documents and chat retrieval isolated in their own workspace.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="workspace-name">Name</Label>
            <Input
              id="workspace-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="e.g. Research Papers"
              autoFocus
              maxLength={60}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="workspace-slug">Slug (optional)</Label>
            <Input
              id="workspace-slug"
              value={slugTouched ? slug : name.trim() ? slugifyWorkspaceName(name) : ''}
              onChange={(event) => {
                setSlugTouched(true)
                setSlug(event.target.value.toLowerCase())
              }}
              placeholder="research-papers"
              maxLength={63}
              className="font-mono text-xs"
            />
            <p className="text-xs text-muted-foreground">
              Lowercase letters, numbers, and hyphens.
            </p>
          </div>
          {error && (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={createWorkspace.isPending || !name.trim()}>
              {createWorkspace.isPending && <Loader2 className="animate-spin" />}
              Create workspace
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function UploadCard({ workspaceId }: { workspaceId: string }) {
  const upload = useUploadWorkspaceDocument()
  const [chunker, setChunker] = React.useState<DocumentChunker>('recursive')
  const [queue, setQueue] = React.useState<QueuedFile[]>([])
  const [dragging, setDragging] = React.useState(false)

  const update = (id: string, patch: Partial<QueuedFile>) =>
    setQueue((items) => items.map((item) => (item.id === id ? { ...item, ...patch } : item)))

  const start = async (files: File[]) => {
    const items: QueuedFile[] = files.map((file) => ({
      id: `${file.name}-${file.size}-${file.lastModified}-${Math.random()}`,
      file,
      state: 'waiting',
    }))
    setQueue((current) => [...items, ...current.filter((item) => item.state !== 'done')])
    for (const item of items) {
      if (item.file.size > LIMITS.uploadBytes) {
        update(item.id, { state: 'failed', detail: 'Larger than 64 MB' })
        continue
      }
      update(item.id, { state: 'uploading' })
      try {
        const result = await upload.mutateAsync({ file: item.file, workspaceId, chunker })
        update(item.id, {
          state: 'done',
          detail: result.duplicate ? 'Already in workspace' : 'Uploaded and queued',
        })
      } catch (error) {
        update(item.id, { state: 'failed', detail: (error as Error).message })
      }
    }
  }

  const pick = (list: FileList | null) => {
    const files = Array.from(list ?? []).filter((file) => isAllowedDocumentFile(file))
    if (files.length) void start(files)
  }

  return (
    <section className="rounded-xl border bg-card">
      <div className="border-b px-4 py-3">
        <h2 className="text-sm font-semibold">Upload documents</h2>
        <p className="text-xs text-muted-foreground">
          PDF and DOCX files, up to 64 MB each. Processing runs in the background with live stage
          updates.
        </p>
      </div>
      <div className="space-y-4 p-4">
        <ChunkerSelect id="user-chunker-select" value={chunker} onChange={setChunker} />

        <label
          htmlFor="documents-upload"
          onDragOver={(event) => {
            event.preventDefault()
            setDragging(true)
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(event) => {
            event.preventDefault()
            setDragging(false)
            pick(event.dataTransfer.files)
          }}
          className={cn(
            'flex cursor-pointer flex-col items-center justify-center gap-2 rounded-lg border border-dashed px-4 py-8 text-center transition-colors',
            dragging ? 'border-primary bg-primary/5' : 'hover:bg-accent/50',
          )}
        >
          <FileUp className="size-6 text-muted-foreground" aria-hidden="true" />
          <span className="text-sm font-medium">Drop PDF or DOCX files here or choose files</span>
          <span className="text-xs text-muted-foreground">
            Scoped strictly to the selected workspace.
          </span>
          <input
            id="documents-upload"
            type="file"
            accept={ALLOWED_DOCUMENT_ACCEPT}
            multiple
            className="sr-only"
            onChange={(event) => {
              pick(event.target.files)
              event.target.value = ''
            }}
          />
        </label>

        {queue.length > 0 && (
          <ul className="divide-y rounded-lg border" aria-live="polite">
            {queue.map((item) => (
              <li key={item.id} className="flex items-center gap-3 px-3 py-2 text-sm">
                {item.state === 'done' ? (
                  <CheckCircle2 className="size-4 shrink-0 text-emerald-600" aria-hidden="true" />
                ) : item.state === 'failed' ? (
                  <XCircle className="size-4 shrink-0 text-destructive" aria-hidden="true" />
                ) : (
                  <Loader2
                    className={cn(
                      'size-4 shrink-0 text-muted-foreground',
                      item.state === 'uploading' && 'animate-spin',
                    )}
                    aria-hidden="true"
                  />
                )}
                <span className="min-w-0 flex-1 truncate">{item.file.name}</span>
                <span
                  className={cn(
                    'shrink-0 text-xs',
                    item.state === 'failed' ? 'text-destructive' : 'text-muted-foreground',
                  )}
                >
                  {item.state === 'waiting'
                    ? 'Waiting'
                    : item.state === 'uploading'
                      ? 'Uploading…'
                      : item.detail}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  )
}

export function DocumentsWorkspace() {
  const setMobileSidebarOpen = useUiStore((state) => state.setMobileSidebarOpen)
  const selectedWorkspaceId = useUiStore((state) => state.selectedWorkspaceId)
  const setSelectedWorkspaceId = useUiStore((state) => state.setSelectedWorkspaceId)

  const workspacesQuery = useWorkspaces()
  const [newWorkspaceOpen, setNewWorkspaceOpen] = React.useState(false)
  const [previewDoc, setPreviewDoc] = React.useState<{ id: string; title: string } | null>(null)
  const [confirmDelete, setConfirmDelete] = React.useState<TeamDocumentDTO | null>(null)

  const workspacesData = workspacesQuery.data
  const workspaces = React.useMemo(
    () => workspacesData?.workspaces ?? [],
    [workspacesData?.workspaces],
  )
  const isCore = workspacesData?.backend === 'core'

  const activeWorkspace = React.useMemo(() => {
    if (!workspaces.length) return null
    return (
      workspaces.find((w) => w.id === selectedWorkspaceId) ??
      workspaces.find((w) => w.id === workspacesData?.personalWorkspaceId) ??
      workspaces[0] ??
      null
    )
  }, [selectedWorkspaceId, workspaces, workspacesData?.personalWorkspaceId])

  const activeWorkspaceId = activeWorkspace?.id ?? null

  // Keep persisted selection aligned when workspaces load or a workspace disappeared.
  React.useEffect(() => {
    if (activeWorkspaceId && activeWorkspaceId !== selectedWorkspaceId) {
      setSelectedWorkspaceId(activeWorkspaceId)
    }
  }, [activeWorkspaceId, selectedWorkspaceId, setSelectedWorkspaceId])

  const sseState = useWorkspaceDocumentsEventSync(activeWorkspaceId, Boolean(isCore && activeWorkspaceId))

  const docsQuery = useWorkspaceDocuments(activeWorkspaceId, {
    enabled: Boolean(isCore && activeWorkspaceId),
    pollIntervalMs: sseState.connected ? false : 3_000,
  })

  const removeDoc = useRemoveWorkspaceDocument()
  const removingId = removeDoc.isPending ? removeDoc.variables?.id : undefined
  const canDelete = activeWorkspace?.role === 'owner'
  const canUpload = activeWorkspace?.role === 'owner' || activeWorkspace?.role === 'editor'

  const documents = docsQuery.data?.documents ?? []

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col">
      <header className="sticky top-0 z-20 flex h-14 shrink-0 items-center gap-2 border-b bg-background/95 px-3 backdrop-blur sm:px-4">
        <Button
          variant="ghost"
          size="icon"
          className="lg:hidden"
          onClick={() => setMobileSidebarOpen(true)}
        >
          <Menu />
          <span className="sr-only">Open sidebar</span>
        </Button>

        <h1 className="min-w-0 flex-1 truncate text-sm font-semibold tracking-tight">Documents</h1>

        {isCore && workspaces.length > 0 && (
          <div className="flex items-center gap-2">
            <Select
              value={activeWorkspaceId ?? undefined}
              onValueChange={(value) => setSelectedWorkspaceId(value)}
            >
              <SelectTrigger
                className="h-8 w-auto min-w-[9rem] max-w-[14rem] gap-1.5 text-xs font-medium"
                aria-label="Workspace"
              >
                <Database className="size-3.5 shrink-0 opacity-70" aria-hidden="true" />
                <SelectValue placeholder="Workspace" />
              </SelectTrigger>
              <SelectContent align="end">
                {workspaces.map((ws) => (
                  <SelectItem key={ws.id} value={ws.id} className="text-xs">
                    <span className="inline-flex items-center gap-2">
                      <span className="truncate">{ws.name}</span>
                      <Badge variant="outline" className="px-1 py-0 text-[10px] font-normal capitalize">
                        {ws.role}
                      </Badge>
                    </span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Button variant="outline" size="sm" className="h-8 gap-1.5 text-xs" onClick={() => setNewWorkspaceOpen(true)}>
              <FolderPlus className="size-3.5" />
              <span className="hidden sm:inline">New workspace</span>
            </Button>
          </div>
        )}
      </header>

      <main className="flex-1 overflow-y-auto px-4 py-6 sm:px-6">
        <div className="mx-auto max-w-5xl space-y-6">
          {workspacesQuery.isLoading ? (
            <div className="space-y-4">
              <Skeleton className="h-44 rounded-xl" />
              <Skeleton className="h-64 rounded-xl" />
            </div>
          ) : workspacesQuery.isError ? (
            <p role="alert" className="rounded-lg border border-destructive/40 bg-destructive/5 p-4 text-sm text-destructive">
              Could not load workspaces: {workspacesQuery.error.message}
            </p>
          ) : !isCore ? (
            <div className="rounded-xl border bg-card p-6 text-center">
              <Database className="mx-auto mb-2 size-6 text-muted-foreground" aria-hidden="true" />
              <h2 className="text-sm font-semibold">Per-user workspaces are disabled</h2>
              <p className="mx-auto mt-1 max-w-md text-xs text-muted-foreground">
                This instance is running without <code className="font-mono">CORE_API_URL</code>.
                Documents are managed globally in the Admin console.
              </p>
            </div>
          ) : activeWorkspace ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-lg font-semibold tracking-tight">{activeWorkspace.name}</h2>
                  <p className="text-xs text-muted-foreground">
                    <span className="font-mono">{activeWorkspace.slug}</span> · your role:{' '}
                    <span className="capitalize">{activeWorkspace.role}</span> ·{' '}
                    {plural(documents.length, 'document')}
                  </p>
                </div>
                <Badge variant="outline" className="gap-1.5 text-[11px] font-normal text-muted-foreground">
                  <Radio
                    className={cn(
                      'size-3',
                      sseState.connected ? 'text-emerald-500' : 'text-muted-foreground',
                    )}
                    aria-hidden="true"
                  />
                  {sseState.connected ? 'Live updates' : 'Auto-refresh'}
                </Badge>
              </div>

              {canUpload && <UploadCard workspaceId={activeWorkspace.id} />}

              <section className="rounded-xl border bg-card">
                <div className="border-b px-4 py-3">
                  <h2 className="text-sm font-semibold">In this workspace</h2>
                  <p className="text-xs text-muted-foreground">
                    Every document indexed for retrieval when this workspace is active in chat.
                  </p>
                </div>

                {docsQuery.isLoading ? (
                  <div className="space-y-2 p-4">
                    <Skeleton className="h-10 w-full" />
                    <Skeleton className="h-10 w-full" />
                  </div>
                ) : docsQuery.isError ? (
                  <p role="alert" className="px-4 py-4 text-sm text-destructive">
                    Could not load documents: {docsQuery.error.message}
                  </p>
                ) : documents.length === 0 ? (
                  <p className="px-4 py-8 text-center text-sm text-muted-foreground">
                    No documents in this workspace yet. Upload a PDF or DOCX above to get started.
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-sm">
                      <caption className="sr-only">Documents in {activeWorkspace.name}</caption>
                      <thead className="border-b text-xs text-muted-foreground">
                        <tr>
                          <th scope="col" className="px-4 py-2.5 font-medium">
                            Document
                          </th>
                          <th scope="col" className="px-4 py-2.5 font-medium">
                            Chunker
                          </th>
                          <th scope="col" className="px-4 py-2.5 font-medium">
                            Status
                          </th>
                          <th scope="col" className="px-4 py-2.5 text-right font-medium">
                            Chunks
                          </th>
                          <th scope="col" className="px-4 py-2.5 font-medium">
                            Uploaded
                          </th>
                          <th scope="col" className="px-4 py-2.5 text-right font-medium">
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
                                <span className="mt-0.5 block text-xs font-normal text-destructive">
                                  {doc.error}
                                </span>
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
                                size="sm"
                                className="h-8 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
                                disabled={doc.status !== 'ready' || doc.chunks === 0}
                                onClick={() => setPreviewDoc({ id: doc.id, title: doc.title })}
                              >
                                <Eye className="size-3.5" />
                                <span className="hidden sm:inline">Preview chunks</span>
                              </Button>
                              {canDelete && (
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  className="size-8 text-muted-foreground hover:text-destructive"
                                  aria-label={`Remove ${doc.title}`}
                                  disabled={removingId === doc.id}
                                  onClick={() => setConfirmDelete(doc)}
                                >
                                  {removingId === doc.id ? (
                                    <Loader2 className="animate-spin" />
                                  ) : (
                                    <Trash2 />
                                  )}
                                </Button>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </>
          ) : null}
        </div>
      </main>

      <NewWorkspaceDialog
        open={newWorkspaceOpen}
        onOpenChange={setNewWorkspaceOpen}
        onCreated={(created) => setSelectedWorkspaceId(created.id)}
      />

      <ChunkPreviewDialog
        document={previewDoc}
        workspaceId={activeWorkspaceId}
        onOpenChange={(open) => !open && setPreviewDoc(null)}
      />

      <AlertDialog open={confirmDelete !== null} onOpenChange={(open) => !open && setConfirmDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {confirmDelete?.title}?</AlertDialogTitle>
            <AlertDialogDescription>
              Every chunk indexed from this document is removed too, so answers in this workspace
              stop drawing on it immediately. This cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => {
                if (confirmDelete && activeWorkspaceId) {
                  removeDoc.mutate({
                    id: confirmDelete.id,
                    title: confirmDelete.title,
                    workspaceId: activeWorkspaceId,
                  })
                }
              }}
            >
              Remove document
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
