import { CHUNKER_OPTIONS, DOCUMENT_STAGES } from '@/lib/validations/documents'
import type { TeamDocumentDTO, TeamDocumentStatus } from '@/types/admin'
import type { DocumentChunker, DocumentStage } from '@/types/documents'

export const DOCUMENT_STAGE_LABELS: Record<DocumentStage, string> = {
  queued: 'Queued',
  download: 'Downloading',
  parse: 'Parsing',
  chunk: 'Chunking',
  embed: 'Embedding',
  index: 'Indexing',
  ready: 'Ready',
  failed: 'Failed',
}

export const PIPELINE_STAGES: readonly DocumentStage[] = [
  'queued',
  'download',
  'parse',
  'chunk',
  'embed',
  'index',
  'ready',
]

export function chunkerShortLabel(chunker?: DocumentChunker): string {
  const match = CHUNKER_OPTIONS.find((opt) => opt.value === chunker)
  return match?.shortLabel ?? 'Fixed'
}

export function stageIndex(stage?: DocumentStage): number {
  if (!stage) return 0
  const idx = PIPELINE_STAGES.indexOf(stage)
  return idx >= 0 ? idx : 0
}

export function stageProgressPercent(doc: Pick<TeamDocumentDTO, 'status' | 'stage' | 'progressCurrent' | 'progressTotal'>): number {
  if (doc.status === 'ready' || doc.stage === 'ready') return 100
  if (doc.status === 'failed' || doc.stage === 'failed') return 0
  if (doc.stage === 'embed' && (doc.progressTotal ?? 0) > 0) {
    const ratio = Math.min(1, Math.max(0, (doc.progressCurrent ?? 0) / (doc.progressTotal ?? 1)))
    // Embedding spans ~55% → 90% of the pipeline bar.
    return Math.round(55 + ratio * 35)
  }
  switch (doc.stage) {
    case 'queued':
      return 8
    case 'download':
      return 20
    case 'parse':
      return 35
    case 'chunk':
      return 48
    case 'embed':
      return 55
    case 'index':
      return 92
    default:
      return doc.status === 'indexing' ? 40 : 8
  }
}

const VALID_STATUSES: readonly TeamDocumentStatus[] = ['pending', 'indexing', 'ready', 'failed']
const VALID_CHUNKERS: readonly DocumentChunker[] = ['fixed', 'recursive']

function defaultStage(status: TeamDocumentStatus): DocumentStage {
  if (status === 'ready') return 'ready'
  if (status === 'failed') return 'failed'
  if (status === 'indexing') return 'parse'
  return 'queued'
}

/**
 * Normalizes a raw `core_api` `CoreDocumentOut` payload (from SSE `event: documents`)
 * into a typed `TeamDocumentDTO`. Returns null if the payload shape is unexpected.
 */
export function parseDocumentEventsPayload(rawJson: string): TeamDocumentDTO[] | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawJson)
  } catch {
    return null
  }
  const list =
    parsed && typeof parsed === 'object' && Array.isArray((parsed as { data?: unknown }).data)
      ? (parsed as { data: unknown[] }).data
      : null
  if (!list) return null

  const out: TeamDocumentDTO[] = []
  for (const item of list) {
    if (!item || typeof item !== 'object') return null
    const v = item as Record<string, unknown>
    if (
      typeof v['id'] !== 'string' ||
      typeof v['status'] !== 'string' ||
      typeof v['chunk_count'] !== 'number' ||
      typeof v['created_at'] !== 'string' ||
      typeof v['updated_at'] !== 'string'
    ) {
      return null
    }
    const status: TeamDocumentStatus = (VALID_STATUSES as readonly string[]).includes(v['status'])
      ? (v['status'] as TeamDocumentStatus)
      : 'pending'
    const chunker: DocumentChunker =
      typeof v['chunker'] === 'string' && (VALID_CHUNKERS as readonly string[]).includes(v['chunker'])
        ? (v['chunker'] as DocumentChunker)
        : 'fixed'
    const stage: DocumentStage =
      typeof v['stage'] === 'string' && (DOCUMENT_STAGES as readonly string[]).includes(v['stage'])
        ? (v['stage'] as DocumentStage)
        : defaultStage(status)
    const progressCurrent =
      typeof v['progress_current'] === 'number' && Number.isFinite(v['progress_current'])
        ? Math.max(0, Math.floor(v['progress_current']))
        : 0
    const progressTotal =
      typeof v['progress_total'] === 'number' && Number.isFinite(v['progress_total'])
        ? Math.max(0, Math.floor(v['progress_total']))
        : 0

    out.push({
      id: v['id'],
      ...(typeof v['workspace_id'] === 'string' ? { workspaceId: v['workspace_id'] } : {}),
      title: typeof v['title'] === 'string' ? v['title'] : 'Untitled document',
      status,
      chunks: v['chunk_count'],
      chunker,
      stage,
      progressCurrent,
      progressTotal,
      error: typeof v['last_error'] === 'string' ? v['last_error'] : null,
      createdAt: v['created_at'],
      updatedAt: v['updated_at'],
    })
  }
  return out
}
