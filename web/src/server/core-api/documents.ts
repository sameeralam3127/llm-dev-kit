import 'server-only'

import { isServiceErrorCode, type ServiceErrorCode, serviceErrorMessage } from '@/lib/service-errors'
import { ApiError } from '@/server/http'
import type { TeamDocumentDTO, TeamDocumentStatus } from '@/types/admin'

/**
 * core-api's `/api/v1/documents`, in the shared team workspace (the lite
 * profile). An upload is stored and queued in one transaction there; the
 * ingest-worker parses, chunks and embeds it afterwards, so a document moves
 * pending → indexing → ready (or failed) on its own and the page polls.
 */

export interface CoreCaller {
  baseUrl: string
  /** The signed-in user's own access token: core-api checks their role. */
  token: string
  workspaceId: string
  fetch?: typeof globalThis.fetch
  timeoutMs?: number
}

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

/** App-owned text only: core-api's own messages stay in core-api. */
const failure = (code: ServiceErrorCode) => new ApiError(code, serviceErrorMessage(code))

async function call(path: string, init: RequestInit, caller: CoreCaller, timeoutMs: number) {
  const { baseUrl, token, workspaceId, fetch = globalThis.fetch } = caller
  let response: Response
  try {
    response = await fetch(`${baseUrl.replace(/\/$/, '')}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${token}`, 'X-Workspace-Id': workspaceId },
      cache: 'no-store',
      signal: AbortSignal.timeout(caller.timeoutMs ?? timeoutMs),
    })
  } catch (error) {
    if (error instanceof DOMException && error.name === 'TimeoutError') {
      throw failure('timeout')
    }
    throw failure('upstream_unavailable')
  }
  if (!response.ok) {
    // Keep a known code; never forward core-api's text.
    const body = (await response.json().catch(() => null)) as { error?: { code?: unknown } } | null
    const upstream = body?.error?.code
    const code: ServiceErrorCode =
      isServiceErrorCode(upstream) && upstream !== 'internal' ? upstream : 'upstream_error'
    throw failure(code)
  }
  return (await response.json().catch(() => null)) as Record<string, unknown> | null
}

/** The team workspace's documents, newest first. */
export async function listTeamDocuments(caller: CoreCaller): Promise<TeamDocumentDTO[]> {
  const body = await call('/api/v1/documents', { method: 'GET' }, caller, LIST_TIMEOUT_MS)
  const data = body?.['data']
  if (!Array.isArray(data) || !data.every(isDocument)) throw failure('upstream_error')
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
  if (!isDocument(data)) throw failure('upstream_error')
  return { document: toDTO(data), duplicate: body?.['duplicate'] === true }
}
