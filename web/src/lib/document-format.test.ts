import { describe, expect, it } from 'vitest'

import { parseDocumentEventsPayload, stageProgressPercent } from './document-format'

describe('parseDocumentEventsPayload', () => {
  it('parses core-api SSE documents payloads with stage and progress', () => {
    const raw = JSON.stringify({
      data: [
        {
          id: 'doc-1',
          workspace_id: 'ws-1',
          title: 'report.docx',
          status: 'indexing',
          chunk_count: 0,
          chunker: 'recursive',
          stage: 'embed',
          progress_current: 5,
          progress_total: 10,
          last_error: null,
          created_at: '2026-12-22T10:00:00Z',
          updated_at: '2026-12-22T10:00:05Z',
        },
      ],
    })
    expect(parseDocumentEventsPayload(raw)).toEqual([
      {
        id: 'doc-1',
        workspaceId: 'ws-1',
        title: 'report.docx',
        status: 'indexing',
        chunks: 0,
        chunker: 'recursive',
        stage: 'embed',
        progressCurrent: 5,
        progressTotal: 10,
        error: null,
        createdAt: '2026-12-22T10:00:00Z',
        updatedAt: '2026-12-22T10:00:05Z',
      },
    ])
  })

  it('returns null for malformed JSON or unexpected shapes', () => {
    expect(parseDocumentEventsPayload('{oops')).toBeNull()
    expect(parseDocumentEventsPayload(JSON.stringify({ docs: [] }))).toBeNull()
  })
})

describe('stageProgressPercent', () => {
  it('reflects embedding progress smoothly', () => {
    expect(
      stageProgressPercent({
        status: 'indexing',
        stage: 'embed',
        progressCurrent: 5,
        progressTotal: 10,
      }),
    ).toBe(73)
    expect(stageProgressPercent({ status: 'ready', stage: 'ready' })).toBe(100)
    expect(stageProgressPercent({ status: 'failed', stage: 'failed' })).toBe(0)
  })
})
