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
  listTeamDocuments,
  listTeamIngestionJobs,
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
        title: 'handbook.pdf',
        status: 'ready',
        chunks: 12,
        error: null,
        createdAt: '2026-12-04T10:00:00Z',
        updatedAt: '2026-12-04T10:00:05Z',
      },
      expect.objectContaining({ status: 'failed', chunks: 0, error: 'Document processing failed' }),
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

const jobRow = (over: Record<string, unknown> = {}) => ({
  id: 42,
  document_id: '0b9d7c1e-0000-4000-8000-000000000001',
  workspace_id: 'ws-team',
  title: 'api-upload.pdf',
  state: 'succeeded',
  attempts: 1,
  max_attempts: 5,
  last_error: null,
  chunk_count: 14,
  created_at: '2026-12-04T10:00:00Z',
  updated_at: '2026-12-04T10:00:05Z',
  locked_at: null,
  ...over,
})

describe('listTeamIngestionJobs', () => {
  it('calls core-api /documents/jobs and maps queue jobs cleanly', async () => {
    const core = fakeCore(() =>
      Response.json({
        data: [
          jobRow({ id: 44, state: 'queued', attempts: 0, chunk_count: 0 }),
          jobRow({ id: 43, state: 'running', attempts: 1, chunk_count: 0, locked_at: '2026-12-04T10:00:02Z' }),
          jobRow({ id: 42, state: 'succeeded', attempts: 1, chunk_count: 14 }),
          jobRow({
            id: 41,
            title: null,
            state: 'failed',
            attempts: 5,
            chunk_count: 0,
            last_error: 'The model gateway was unavailable',
          }),
        ],
      }),
    )

    const jobs = await listTeamIngestionJobs({ ...CALLER, fetch: core.fetch })

    expect(core.calls).toHaveLength(1)
    expect(core.calls[0]!.url).toBe(`${BASE}/api/v1/documents/jobs?limit=50`)
    const headers = new Headers(core.calls[0]!.init.headers)
    expect(headers.get('authorization')).toBe(`Bearer ${USER_BEARER}`)
    expect(headers.get('x-workspace-id')).toBe('ws-team')
    expect(jobs).toEqual([
      {
        id: '44',
        filename: 'api-upload.pdf',
        sizeBytes: null,
        status: 'queued',
        chunks: null,
        error: null,
        startedAt: '2026-12-04T10:00:00Z',
        finishedAt: null,
        uploadedBy: null,
        source: 'queue',
        attempts: 0,
        maxAttempts: 5,
        documentId: '0b9d7c1e-0000-4000-8000-000000000001',
      },
      expect.objectContaining({ id: '43', status: 'running', chunks: null, finishedAt: null, attempts: 1 }),
      expect.objectContaining({
        id: '42',
        status: 'succeeded',
        chunks: 14,
        finishedAt: '2026-12-04T10:00:05Z',
        source: 'queue',
      }),
      expect.objectContaining({
        id: '41',
        filename: 'Untitled document',
        status: 'failed',
        chunks: null,
        error: 'The model gateway was unavailable',
        finishedAt: '2026-12-04T10:00:05Z',
        attempts: 5,
        maxAttempts: 5,
      }),
    ])
  })

  it('bounds the limit parameter between 1 and 200', async () => {
    const core = fakeCore(() => Response.json({ data: [] }))
    await listTeamIngestionJobs({ ...CALLER, fetch: core.fetch }, 0)
    await listTeamIngestionJobs({ ...CALLER, fetch: core.fetch }, 999)
    await listTeamIngestionJobs({ ...CALLER, fetch: core.fetch }, Number.NaN)
    expect(core.calls.map((c) => c.url)).toEqual([
      `${BASE}/api/v1/documents/jobs?limit=1`,
      `${BASE}/api/v1/documents/jobs?limit=200`,
      `${BASE}/api/v1/documents/jobs?limit=50`,
    ])
  })

  it('treats an unknown state as queued', async () => {
    const core = fakeCore(() => Response.json({ data: [jobRow({ state: 'retrying' })] }))
    const [job] = await listTeamIngestionJobs({ ...CALLER, fetch: core.fetch })
    expect(job!.status).toBe('queued')
    expect(job!.finishedAt).toBeNull()
  })

  it('rejects an unexpected payload shape as upstream_error', async () => {
    const core = fakeCore(() => Response.json({ data: [{ id: 'not-a-number' }] }))
    await expect(listTeamIngestionJobs({ ...CALLER, fetch: core.fetch })).rejects.toMatchObject({
      code: 'upstream_error',
    })
  })

  it('keeps forbidden code without leaking core-api text', async () => {
    const core = fakeCore(() =>
      Response.json({ error: { code: 'forbidden', message: 'Synthetic internal text' } }, { status: 403 }),
    )
    const failure = await listTeamIngestionJobs({ ...CALLER, fetch: core.fetch }).catch((e) => e)
    expect(failure).toMatchObject({ code: 'forbidden' })
    expect(String(failure.message)).not.toContain('Synthetic')
  })
})
