import 'server-only'

import { call, type CoreCaller, upstreamError } from '@/server/core-api/client'
import type { TeamDocumentDTO, TeamDocumentStatus } from '@/types/admin'

export type { CoreCaller } from '@/server/core-api/client'

/**
 * core-api's `/api/v1/documents`, in the shared team workspace (the lite
 * profile). An upload is stored and queued in one transaction there; the
 * ingest-worker parses, chunks and embeds it afterwards, so a document moves
 * pending → indexing → ready (or failed) on its own and the page polls.
 */

const LIST_TIMEOUT_MS = 10_000
/** core-api only stores the upload; the slow part happens in the worker. */
const UPLOAD_TIMEOUT_MS = 60_000

const STATUSES: readonly TeamDocumentStatus[] = ['pending', 'indexing', 'ready', 'failed']

interface CoreDocumentOut {
  id: string
  title: string | null
  status: string
  chunk_count: number
  last_error: string | null
  created_at: string
  updated_at: string
}

function isDocument(value: unknown): value is CoreDocumentOut {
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

function toDTO(d: CoreDocumentOut): TeamDocumentDTO {
  return {
    id: d.id,
    title: d.title ?? 'Untitled document',
    // A status this version does not know yet is still in flight.
    status: (STATUSES as readonly string[]).includes(d.status)
      ? (d.status as TeamDocumentStatus)
      : 'pending',
    chunks: d.chunk_count,
    // core-api already maps worker failures onto fixed public text.
    error: typeof d.last_error === 'string' ? d.last_error : null,
    createdAt: d.created_at,
    updatedAt: d.updated_at,
  }
}

/** The team workspace's documents, newest first. */
export async function listTeamDocuments(caller: CoreCaller): Promise<TeamDocumentDTO[]> {
  const body = await call('/api/v1/documents', { method: 'GET' }, caller, LIST_TIMEOUT_MS)
  const data = body?.['data']
  if (!Array.isArray(data) || !data.every(isDocument)) throw upstreamError()
  return data.map(toDTO)
}

/** Store one PDF and queue it; `duplicate` when these exact bytes are already there. */
export async function uploadTeamDocument(
  file: File,
  caller: CoreCaller,
): Promise<{ document: TeamDocumentDTO; duplicate: boolean }> {
  const form = new FormData()
  form.append('file', file, file.name)
  const body = await call('/api/v1/documents', { method: 'POST', body: form }, caller, UPLOAD_TIMEOUT_MS)
  const data = body?.['data']
  if (!isDocument(data)) throw upstreamError()
  return { document: toDTO(data), duplicate: body?.['duplicate'] === true }
}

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
