'use client'

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import * as React from 'react'
import { toast } from 'sonner'

import { api, queryKeys } from '@/lib/api-client'
import { parseDocumentEventsPayload } from '@/lib/document-format'
import type { CreateWorkspaceInput } from '@/lib/validations/documents'
import type { TeamDocumentDTO } from '@/types/admin'
import type { DocumentChunker, WorkspaceDocumentsResponse } from '@/types/documents'

export function useWorkspaces() {
  return useQuery({
    queryKey: queryKeys.workspaces(),
    queryFn: ({ signal }) => api.workspaces.list(signal),
    staleTime: 60_000,
  })
}

export function useCreateWorkspace() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: CreateWorkspaceInput) => api.workspaces.create(input),
    onSuccess: (workspace) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.workspaces() })
      toast.success(`Created workspace “${workspace.name}”`)
    },
    onError: (error: Error) => {
      toast.error('Could not create workspace', { description: error.message })
    },
  })
}

export function useWorkspaceDocuments(
  workspaceId: string | null,
  options: { enabled?: boolean; pollIntervalMs?: number | false } = {},
) {
  const { enabled = true, pollIntervalMs } = options
  return useQuery({
    queryKey: queryKeys.documents(workspaceId),
    queryFn: ({ signal }) => api.documents.list(workspaceId, signal),
    enabled,
    refetchInterval: (query) => {
      if (pollIntervalMs === false) return false
      const hasInFlight = query.state.data?.documents?.some(
        (d) => d.status === 'pending' || d.status === 'indexing',
      )
      if (!hasInFlight) return false
      return pollIntervalMs ?? 3_000
    },
  })
}

export function useUploadWorkspaceDocument() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: { file: File; workspaceId: string | null; chunker: DocumentChunker }) =>
      api.documents.upload(input),
    onSuccess: (result, variables) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.documents(variables.workspaceId) })
      if (result.duplicate) {
        toast.info(`${variables.file.name} is already uploaded`, {
          description: 'The same file is in this workspace, so nothing new was queued.',
        })
      } else {
        toast.success(`Uploaded ${variables.file.name}`, {
          description: 'It is being indexed in the background; live progress appears below.',
        })
      }
    },
    onError: (error: Error, variables) => {
      toast.error(`Could not upload ${variables.file.name}`, { description: error.message })
    },
  })
}

export function useRemoveWorkspaceDocument() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: { id: string; title: string; workspaceId: string | null }) =>
      api.documents.remove(input.id, input.workspaceId),
    onSuccess: (_result, variables) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.documents(variables.workspaceId) })
      toast.success(`Removed ${variables.title}`, {
        description: 'Answers in this workspace no longer draw on it.',
      })
    },
    onError: (error: Error, variables) => {
      toast.error(`Could not remove ${variables.title}`, { description: error.message })
    },
  })
}

export function useDocumentChunks(params: {
  documentId: string | null
  workspaceId?: string | null
  limit?: number
  offset?: number
  admin?: boolean
}) {
  const { documentId, workspaceId = null, limit = 50, offset = 0, admin = false } = params
  return useQuery({
    queryKey: admin
      ? queryKeys.adminDocumentChunks(documentId ?? '', limit, offset)
      : queryKeys.documentChunks(workspaceId, documentId ?? '', limit, offset),
    queryFn: ({ signal }) =>
      admin
        ? api.admin.documentChunks(documentId ?? '', { limit, offset }, signal)
        : api.documents.chunks(documentId ?? '', { workspaceId, limit, offset }, signal),
    enabled: documentId !== null,
  })
}

export interface DocumentEventsState {
  connected: boolean
  fallbackToPolling: boolean
}

/**
 * Subscribe to live document progress updates via EventSource. Automatically
 * reconnects with backoff and signals `fallbackToPolling` while disconnected so
 * callers can keep the table fresh via React Query polling.
 */
export function useDocumentEvents(options: {
  url: string | null
  enabled: boolean
  onDocuments: (documents: TeamDocumentDTO[]) => void
}): DocumentEventsState {
  const { url, enabled, onDocuments } = options
  const onDocumentsRef = React.useRef(onDocuments)
  onDocumentsRef.current = onDocuments

  const [state, setState] = React.useState<DocumentEventsState>({
    connected: false,
    fallbackToPolling: false,
  })

  React.useEffect(() => {
    if (!enabled || !url || typeof EventSource === 'undefined') {
      setState({ connected: false, fallbackToPolling: Boolean(enabled && url) })
      return
    }

    let cancelled = false
    let source: EventSource | null = null
    let retryTimer: number | null = null
    let attempt = 0

    const connect = () => {
      if (cancelled) return
      source = new EventSource(url)

      source.addEventListener('open', () => {
        if (cancelled) return
        attempt = 0
        setState({ connected: true, fallbackToPolling: false })
      })

      const handleFrame = (event: MessageEvent<string>) => {
        if (cancelled) return
        const docs = parseDocumentEventsPayload(event.data)
        if (docs) onDocumentsRef.current(docs)
      }

      source.addEventListener('documents', handleFrame as EventListener)

      source.addEventListener('error', () => {
        if (cancelled) return
        source?.close()
        source = null
        setState({ connected: false, fallbackToPolling: true })
        attempt += 1
        const delayMs = Math.min(30_000, 1_000 * 2 ** Math.min(attempt, 5))
        retryTimer = window.setTimeout(connect, delayMs)
      })
    }

    connect()

    return () => {
      cancelled = true
      if (retryTimer !== null) window.clearTimeout(retryTimer)
      source?.close()
    }
  }, [enabled, url])

  return state
}

/** Updates a workspace documents React Query cache entry from an SSE payload. */
export function useWorkspaceDocumentsEventSync(
  workspaceId: string | null,
  enabled: boolean,
): DocumentEventsState {
  const queryClient = useQueryClient()
  const url = workspaceId
    ? `/api/documents/events?workspaceId=${encodeURIComponent(workspaceId)}`
    : null

  const onDocuments = React.useCallback(
    (documents: TeamDocumentDTO[]) => {
      queryClient.setQueryData<WorkspaceDocumentsResponse>(
        queryKeys.documents(workspaceId),
        (current) => ({
          backend: 'core',
          workspaceId: current?.workspaceId ?? workspaceId,
          documents,
        }),
      )
    },
    [queryClient, workspaceId],
  )

  return useDocumentEvents({ url, enabled: enabled && Boolean(url), onDocuments })
}
