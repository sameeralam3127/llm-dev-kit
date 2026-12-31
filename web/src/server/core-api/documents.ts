import 'server-only'

import { DOCUMENT_STAGES, sanitizeDocumentFilename } from '@/lib/validations/documents'
import { call, type CoreCaller, failure, upstreamError } from '@/server/core-api/client'
import { internalTraceHeaders } from '@/server/observability'
import type { TeamDocumentDTO, TeamDocumentStatus } from '@/types/admin'
import type { DocumentChunkDTO, DocumentChunker, DocumentChunksPageDTO, DocumentStage } from '@/types/documents'

export type { CoreCaller } from '@/server/core-api/client'

/**
 * core-api's `/api/v1/documents`, scoped by `X-Workspace-Id`. An upload is
 * stored and queued in one transaction there; the ingest-worker parses, chunks
 * and embeds it afterwards, moving through queued → download → parse → chunk →
 * embed → index → ready (or failed).
 */

const LIST_TIMEOUT_MS = 10_000
/** core-api only stores the upload; the slow part happens in the worker. */
const UPLOAD_TIMEOUT_MS = 60_000

const STATUSES: readonly TeamDocumentStatus[] = ['pending', 'indexing', 'ready', 'failed']
const CHUNKERS: readonly DocumentChunker[] = ['fixed', 'recursive']

export interface CoreDocumentOut {
  id: string
  workspace_id?: string
  title: string | null
  status: string
  chunk_count: number
  chunker?: string
  stage?: string
  progress_current?: number
  progress_total?: number
  last_error: string | null
  created_at: string
  updated_at: string
}

export function isCoreDocument(value: unknown): value is CoreDocumentOut {
  if (!value || typeof value !== 'object') return false
  const v = value as Record<string, unknown>
  return (
    typeof v['id'] === 'string' &&
    typeof v['status'] === 'string' &&
    typeof v['chunk_count'] === 'number' &&
    typeof v['created_at'] === 'string' &&
    typeof v['updated_at'] === 'string'
  )
}

function defaultStage(status: TeamDocumentStatus): DocumentStage {
  if (status === 'ready') return 'ready'
  if (status === 'failed') return 'failed'
  if (status === 'indexing') return 'parse'
  return 'queued'
}

export function toTeamDocumentDTO(d: CoreDocumentOut): TeamDocumentDTO {
  const status: TeamDocumentStatus = (STATUSES as readonly string[]).includes(d.status)
    ? (d.status as TeamDocumentStatus)
    : 'pending'
  const chunker: DocumentChunker =
    typeof d.chunker === 'string' && (CHUNKERS as readonly string[]).includes(d.chunker)
      ? (d.chunker as DocumentChunker)
      : 'fixed'
  const stage: DocumentStage =
    typeof d.stage === 'string' && (DOCUMENT_STAGES as readonly string[]).includes(d.stage)
      ? (d.stage as DocumentStage)
      : defaultStage(status)
  const progressCurrent =
    typeof d.progress_current === 'number' && Number.isFinite(d.progress_current)
      ? Math.max(0, Math.floor(d.progress_current))
      : 0
  const progressTotal =
    typeof d.progress_total === 'number' && Number.isFinite(d.progress_total)
      ? Math.max(0, Math.floor(d.progress_total))
      : 0

  return {
    id: d.id,
    ...(typeof d.workspace_id === 'string' ? { workspaceId: d.workspace_id } : {}),
    title: d.title ?? 'Untitled document',
    status,
    chunks: d.chunk_count,
    chunker,
    stage,
    progressCurrent,
    progressTotal,
    // core-api already maps worker failures onto fixed public text.
    error: typeof d.last_error === 'string' ? d.last_error : null,
    createdAt: d.created_at,
    updatedAt: d.updated_at,
  }
}

/** The workspace's documents, newest first. */
export async function listTeamDocuments(caller: CoreCaller): Promise<TeamDocumentDTO[]> {
  const body = await call('/api/v1/documents', { method: 'GET' }, caller, LIST_TIMEOUT_MS)
  const data = body?.['data']
  if (!Array.isArray(data) || !data.every(isCoreDocument)) throw upstreamError()
  return data.map(toTeamDocumentDTO)
}

export const listWorkspaceDocuments = listTeamDocuments

export interface UploadDocumentOptions {
  chunker?: DocumentChunker
}

/** Store one PDF or DOCX and queue it; `duplicate` when these exact bytes are already there. */
export async function uploadTeamDocument(
  file: File,
  caller: CoreCaller,
  options?: UploadDocumentOptions,
): Promise<{ document: TeamDocumentDTO; duplicate: boolean }> {
  const form = new FormData()
  form.append('file', file, sanitizeDocumentFilename(file.name))
  if (options?.chunker) {
    form.append('chunker', options.chunker)
  }
  const body = await call('/api/v1/documents', { method: 'POST', body: form }, caller, UPLOAD_TIMEOUT_MS)
  const data = body?.['data']
  if (!isCoreDocument(data)) throw upstreamError()
  return { document: toTeamDocumentDTO(data), duplicate: body?.['duplicate'] === true }
}

export const uploadWorkspaceDocument = uploadTeamDocument

/** Remove one document with everything indexed from it. core-api allows it to owners only. */
export async function removeTeamDocument(
  id: string,
  caller: CoreCaller,
): Promise<{ title: string | null }> {
  const body = await call(
    `/api/v1/documents/${encodeURIComponent(id)}`,
    { method: 'DELETE' },
    caller,
    LIST_TIMEOUT_MS,
  )
  const data = body?.['data'] as { title?: unknown } | undefined
  return { title: typeof data?.title === 'string' ? data.title : null }
}

export const removeWorkspaceDocument = removeTeamDocument

function isChunk(value: unknown): value is {
  id: string
  ord: number
  page?: number | null
  text: string
  embed_model?: string
} {
  if (!value || typeof value !== 'object') return false
  const v = value as Record<string, unknown>
  return typeof v['id'] === 'string' && typeof v['ord'] === 'number' && typeof v['text'] === 'string'
}

/** Paginated chunks for a single document inside the caller's workspace. */
export async function listDocumentChunks(
  documentId: string,
  caller: CoreCaller,
  params: { limit?: number; offset?: number } = {},
): Promise<DocumentChunksPageDTO> {
  const query = new URLSearchParams()
  if (params.limit !== undefined) query.set('limit', String(params.limit))
  if (params.offset !== undefined) query.set('offset', String(params.offset))
  const suffix = query.size ? `?${query.toString()}` : ''
  const body = await call(
    `/api/v1/documents/${encodeURIComponent(documentId)}/chunks${suffix}`,
    { method: 'GET' },
    caller,
    LIST_TIMEOUT_MS,
  )
  const data = body?.['data'] as Record<string, unknown> | undefined
  if (
    !data ||
    typeof data['document_id'] !== 'string' ||
    typeof data['total'] !== 'number' ||
    typeof data['limit'] !== 'number' ||
    typeof data['offset'] !== 'number' ||
    !Array.isArray(data['chunks']) ||
    !data['chunks'].every(isChunk)
  ) {
    throw upstreamError()
  }

  const chunks: DocumentChunkDTO[] = data['chunks'].map((c) => ({
    id: c.id,
    ord: c.ord,
    page: typeof c.page === 'number' && Number.isInteger(c.page) ? c.page : null,
    text: c.text,
    embedModel: typeof c.embed_model === 'string' ? c.embed_model : '',
  }))

  return {
    documentId: data['document_id'],
    title: typeof data['title'] === 'string' ? data['title'] : null,
    total: data['total'],
    limit: data['limit'],
    offset: data['offset'],
    chunks,
  }
}

/**
 * Open the SSE stream of live document updates from core-api. Returns the raw
 * upstream Response so the Next.js route can pipe frames straight through.
 */
export async function openDocumentEventsStream(
  caller: CoreCaller,
  signal?: AbortSignal,
): Promise<Response> {
  const { baseUrl, token, workspaceId, fetch = globalThis.fetch } = caller
  let response: Response
  try {
    response = await fetch(`${baseUrl.replace(/\/$/, '')}/api/v1/documents/events`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        'X-Workspace-Id': workspaceId,
        Accept: 'text/event-stream',
        ...internalTraceHeaders(),
      },
      redirect: 'error',
      cache: 'no-store',
      ...(signal ? { signal } : {}),
    })
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw error
    }
    throw failure('upstream_unavailable')
  }
  if (!response.ok || !response.body) {
    await response.body?.cancel().catch(() => undefined)
    throw response.status === 401
      ? failure('unauthorized')
      : response.status === 403
        ? failure('forbidden')
        : response.status === 404
          ? failure('not_found')
          : upstreamError()
  }
  return response
}
