// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/server/http', () => {
  class ApiError extends Error {
    constructor(
      readonly code: string,
      message: string,
    ) {
      super(message)
    }
  }
  return { ApiError }
})

import {
  listDocumentChunks,
  listTeamDocuments,
  removeTeamDocument,
  uploadTeamDocument,
} from './documents'

const BASE = 'http://core-api.test:8030'
// A placeholder, not a credential: the fake core-api only echoes it back.
const USER_BEARER = 'stub-user-bearer'
const CALLER = { baseUrl: BASE, token: USER_BEARER, workspaceId: 'ws-team' }

// core-api's DocumentOut, wrapped as {"data": ...} like every core-api response.
const row = (over: Record<string, unknown> = {}) => ({
  id: '0b9d7c1e-0000-4000-8000-000000000001',
  workspace_id: 'ws-team',
  title: 'handbook.pdf',
  status: 'ready',
  chunk_count: 12,
  last_error: null,
  created_at: '2026-12-04T10:00:00Z',
  updated_at: '2026-12-04T10:00:05Z',
  ...over,
})

function fakeCore(respond: () => Response) {
  const calls: Array<{ url: string; init: RequestInit }> = []
  const fetch = vi.fn(async (url: string, init: RequestInit = {}) => {
    calls.push({ url, init })
    return respond()
  })
  return { fetch: fetch as unknown as typeof globalThis.fetch, calls }
}

describe('listTeamDocuments', () => {
  it("asks core-api as the user, in the team workspace, and maps each document", async () => {
    const core = fakeCore(() =>
      Response.json({ data: [row(), row({ status: 'failed', chunk_count: 0, last_error: 'Document processing failed' })] }),
    )

    const documents = await listTeamDocuments({ ...CALLER, fetch: core.fetch })

    expect(core.calls).toHaveLength(1)
    expect(core.calls[0]!.url).toBe(`${BASE}/api/v1/documents`)
    const headers = new Headers(core.calls[0]!.init.headers)
    expect(headers.get('authorization')).toBe(`Bearer ${USER_BEARER}`)
    expect(headers.get('x-workspace-id')).toBe('ws-team')
    expect(documents).toEqual([
      {
        id: '0b9d7c1e-0000-4000-8000-000000000001',
        workspaceId: 'ws-team',
        title: 'handbook.pdf',
        status: 'ready',
        chunks: 12,
        chunker: 'fixed',
        stage: 'ready',
        progressCurrent: 0,
        progressTotal: 0,
        error: null,
        createdAt: '2026-12-04T10:00:00Z',
        updatedAt: '2026-12-04T10:00:05Z',
      },
      expect.objectContaining({
        status: 'failed',
        stage: 'failed',
        chunks: 0,
        error: 'Document processing failed',
      }),
    ])
  })

  it('treats a status it does not know as pending, so the page keeps asking', async () => {
    const core = fakeCore(() => Response.json({ data: [row({ status: 'reticulating' })] }))
    const [document] = await listTeamDocuments({ ...CALLER, fetch: core.fetch })
    expect(document!.status).toBe('pending')
  })

  it('reports an answer in an unexpected shape as an upstream failure', async () => {
    const core = fakeCore(() => Response.json({ documents: [] }))
    await expect(listTeamDocuments({ ...CALLER, fetch: core.fetch })).rejects.toMatchObject({
      code: 'upstream_error',
    })
  })

  it('says core-api is unreachable when it is', async () => {
    const fetch = vi.fn(async () => {
      throw new TypeError('fetch failed')
    }) as unknown as typeof globalThis.fetch
    await expect(listTeamDocuments({ ...CALLER, fetch })).rejects.toMatchObject({
      code: 'upstream_unavailable',
    })
  })
})

describe('uploadTeamDocument', () => {
  const pdf = () => new File(['%PDF-1.4 SECRET-BODY'], 'handbook.pdf', { type: 'application/pdf' })

  it('sends the file as multipart field "file" and reports it queued', async () => {
    const core = fakeCore(() =>
      Response.json({ data: row({ status: 'pending', chunk_count: 0 }), duplicate: false }, { status: 202 }),
    )

    const result = await uploadTeamDocument(pdf(), { ...CALLER, fetch: core.fetch })

    expect(core.calls[0]!.url).toBe(`${BASE}/api/v1/documents`)
    expect(core.calls[0]!.init.method).toBe('POST')
    const headers = new Headers(core.calls[0]!.init.headers)
    expect(headers.get('authorization')).toBe(`Bearer ${USER_BEARER}`)
    expect(headers.get('x-workspace-id')).toBe('ws-team')
    // fetch must set the multipart boundary itself.
    expect(headers.get('content-type')).toBeNull()
    const sent = (core.calls[0]!.init.body as FormData).get('file') as File
    expect(sent.name).toBe('handbook.pdf')
    expect(result).toEqual({
      duplicate: false,
      document: expect.objectContaining({ title: 'handbook.pdf', status: 'pending', chunks: 0 }),
    })
  })

  it('forwards the chosen chunker when provided', async () => {
    const core = fakeCore(() =>
      Response.json(
        { data: row({ status: 'pending', chunk_count: 0, chunker: 'recursive', stage: 'queued' }), duplicate: false },
        { status: 202 },
      ),
    )
    const docx = new File(
      ['PK\x03\x04'],
      'notes.docx',
      { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
    )

    const result = await uploadTeamDocument(docx, { ...CALLER, fetch: core.fetch }, { chunker: 'recursive' })

    const body = core.calls[0]!.init.body as FormData
    expect(body.get('chunker')).toBe('recursive')
    expect((body.get('file') as File).name).toBe('notes.docx')
    expect(result.document.chunker).toBe('recursive')
    expect(result.document.stage).toBe('queued')
  })

  it('recognises the same file uploaded twice', async () => {
    const core = fakeCore(() => Response.json({ data: row(), duplicate: true }, { status: 200 }))
    const result = await uploadTeamDocument(pdf(), { ...CALLER, fetch: core.fetch })
    expect(result.duplicate).toBe(true)
    expect(result.document.status).toBe('ready')
  })

  it("keeps core-api's error code but never its text", async () => {
    for (const [status, code, expected] of [
      [400, 'invalid_request', 'invalid_request'],
      [403, 'forbidden', 'forbidden'],
      [500, 'internal', 'upstream_error'],
      [502, 'not-a-code', 'upstream_error'],
    ] as const) {
      const core = fakeCore(() =>
        Response.json({ error: { code, message: 'Synthetic core diagnostic' } }, { status }),
      )
      const failure = await uploadTeamDocument(pdf(), { ...CALLER, fetch: core.fetch }).catch((e) => e)
      expect(failure).toMatchObject({ code: expected })
      expect(String(failure.message)).not.toContain('Synthetic')
    }
  })
})

describe('removeTeamDocument', () => {
  it('deletes by id as the user, in the team workspace, and returns the title', async () => {
    const id = '0b9d7c1e-0000-4000-8000-000000000001'
    const core = fakeCore(() => Response.json({ data: { id, title: 'handbook.pdf' } }))

    expect(await removeTeamDocument(id, { ...CALLER, fetch: core.fetch })).toEqual({ title: 'handbook.pdf' })

    expect(core.calls[0]!.url).toBe(`${BASE}/api/v1/documents/${id}`)
    expect(core.calls[0]!.init.method).toBe('DELETE')
    const headers = new Headers(core.calls[0]!.init.headers)
    expect(headers.get('authorization')).toBe(`Bearer ${USER_BEARER}`)
    expect(headers.get('x-workspace-id')).toBe('ws-team')
  })

  it('escapes the id, so it cannot reach another path', async () => {
    const core = fakeCore(() => Response.json({ data: { id: 'x', title: null } }))
    await removeTeamDocument('../workspaces', { ...CALLER, fetch: core.fetch })
    expect(core.calls[0]!.url).toBe(`${BASE}/api/v1/documents/..%2Fworkspaces`)
  })

  it('reports a document that is not there (or not in this workspace) as not found', async () => {
    const core = fakeCore(() =>
      Response.json({ error: { code: 'not_found', message: 'Document not found' } }, { status: 404 }),
    )
    await expect(removeTeamDocument('d1', { ...CALLER, fetch: core.fetch })).rejects.toMatchObject({
      code: 'not_found',
    })
  })
})

describe('listDocumentChunks', () => {
  it('fetches paginated chunks scoped to the workspace', async () => {
    const core = fakeCore(() =>
      Response.json({
        data: {
          document_id: 'd1',
          title: 'handbook.pdf',
          total: 2,
          limit: 50,
          offset: 0,
          chunks: [
            { id: '0b9d7c1e-0000-4000-8000-000000000010', ord: 0, page: 1, text: 'First chunk', embed_model: 'nomic-embed-text' },
            { id: '0b9d7c1e-0000-4000-8000-000000000011', ord: 1, page: null, text: 'Second chunk', embed_model: 'nomic-embed-text' },
          ],
        },
      }),
    )

    const page = await listDocumentChunks('d1', { ...CALLER, fetch: core.fetch }, { limit: 50, offset: 0 })

    expect(core.calls[0]!.url).toBe(`${BASE}/api/v1/documents/d1/chunks?limit=50&offset=0`)
    expect(page).toEqual({
      documentId: 'd1',
      title: 'handbook.pdf',
      total: 2,
      limit: 50,
      offset: 0,
      chunks: [
        { id: '0b9d7c1e-0000-4000-8000-000000000010', ord: 0, page: 1, text: 'First chunk', embedModel: 'nomic-embed-text' },
        { id: '0b9d7c1e-0000-4000-8000-000000000011', ord: 1, page: null, text: 'Second chunk', embedModel: 'nomic-embed-text' },
      ],
    })
  })
})
