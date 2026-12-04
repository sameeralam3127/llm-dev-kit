// @vitest-environment node
// The admin documents page in the lite profile: CORE_API_URL is set, so
// documents go to core-api's shared team workspace, never to the rag-service.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  audit: [] as Array<{ data: Record<string, unknown> }>,
  jobs: 0,
  rag: [] as string[],
}))

const core = vi.hoisted(() => ({
  listTeamDocuments: vi.fn(),
  uploadTeamDocument: vi.fn(),
}))

const llm = vi.hoisted(() => ({
  backendOptions: vi.fn(async () => ({ authorization: 'admin-access-token', workspaceId: 'ws-team' })),
}))

vi.mock('@/lib/env', () => ({
  getEnv: () => ({
    CORE_API_URL: 'http://core-api.test:8030',
    WEB_SERVICE_TOKEN: 'web-service-token-0123456789-0123456789',
    RAG_SERVICE_URL: 'http://rag.test',
    LLM_SERVICE_URL: 'http://llm.test',
  }),
}))
vi.mock('@/lib/llm', () => llm)
vi.mock('@/server/core-api/documents', () => core)
vi.mock('@/server/identity/tokens', () => ({
  mintAccessToken: vi.fn(async () => ({ token: 'admin-access-token', expiresIn: 300 })),
}))
vi.mock('@/server/http', () => {
  class ApiError extends Error {
    constructor(
      readonly code: string,
      message: string,
    ) {
      super(message)
    }
  }
  return { ApiError, notFound: (what: string) => new ApiError('not_found', `${what} not found`) }
})
vi.mock('@/lib/db', () => ({
  db: {
    auditEvent: { create: async (args: { data: Record<string, unknown> }) => void state.audit.push(args) },
    ingestionJob: {
      create: async () => {
        state.jobs += 1
        return { id: 'job-1' }
      },
      update: async () => undefined,
    },
  },
}))

import {
  clearAnswerCache,
  clearDocumentIndex,
  getDocumentStats,
  uploadDocument,
} from '@/server/services/admin-service'

const ADMIN = { id: 'admin-1', email: 'admin@example.test' }
const CALLER = { baseUrl: 'http://core-api.test:8030', token: 'admin-access-token', workspaceId: 'ws-team' }
const actions = () => state.audit.map((entry) => entry.data['action'])
const doc = (over: Record<string, unknown> = {}) => ({
  id: 'd1',
  title: 'handbook.pdf',
  status: 'ready',
  chunks: 12,
  error: null,
  createdAt: '2026-12-04T10:00:00Z',
  updatedAt: '2026-12-04T10:00:05Z',
  ...over,
})
const pdf = () => new File(['%PDF-1.4 SECRET-FILE-CONTENT'], 'handbook.pdf', { type: 'application/pdf' })

beforeEach(() => {
  state.audit = []
  state.jobs = 0
  state.rag = []
  core.listTeamDocuments.mockReset()
  core.uploadTeamDocument.mockReset()
  llm.backendOptions.mockClear()
  // Any call to the rag-service in this profile is a bug.
  vi.stubGlobal('fetch', async (url: string) => {
    state.rag.push(url)
    return new Response('not found', { status: 404 })
  })
})

afterEach(() => vi.unstubAllGlobals())

describe('documents with core-api', () => {
  it("lists the team workspace's documents as the admin, and counts only indexed chunks", async () => {
    core.listTeamDocuments.mockResolvedValue([
      doc(),
      doc({ id: 'd2', status: 'indexing', chunks: 0 }),
      doc({ id: 'd3', status: 'failed', chunks: 3, error: 'Document processing failed' }),
    ])

    const stats = await getDocumentStats(ADMIN.id)

    expect(llm.backendOptions).toHaveBeenCalledWith(ADMIN.id)
    expect(core.listTeamDocuments).toHaveBeenCalledWith(CALLER)
    expect(stats).toEqual({
      backend: 'core',
      index: { status: 'connected', chunks: 12 },
      cache: null,
      documents: [expect.objectContaining({ id: 'd1' }), expect.objectContaining({ id: 'd2' }), expect.objectContaining({ id: 'd3' })],
    })
    expect(state.rag).toEqual([])
  })

  it('shows the index as unreachable, not empty, when core-api is down', async () => {
    core.listTeamDocuments.mockRejectedValue(new Error('down'))
    expect(await getDocumentStats(ADMIN.id)).toEqual({
      backend: 'core',
      index: { status: 'unreachable', chunks: null },
      cache: null,
      documents: null,
    })
  })

  it('queues an upload in core-api and audits it once, with no web-side job and no cache call', async () => {
    core.uploadTeamDocument.mockResolvedValue({
      document: doc({ status: 'pending', chunks: 0 }),
      duplicate: false,
    })

    expect(await uploadDocument(ADMIN, pdf())).toEqual({
      filename: 'handbook.pdf',
      status: 'queued',
      chunks: null,
      cacheCleared: null,
    })
    expect(core.uploadTeamDocument).toHaveBeenCalledWith(expect.any(File), CALLER)
    // core-api tracks ingestion itself; a web-side job would read "running" forever.
    expect(state.jobs).toBe(0)
    expect(state.rag).toEqual([])
    expect(actions()).toEqual(['document.uploaded'])
    expect(JSON.parse(state.audit[0]!.data['detail'] as string)).toEqual({
      bytes: 28,
      documentId: 'd1',
      queued: true,
    })
  })

  it('says so when the same file is already there', async () => {
    core.uploadTeamDocument.mockResolvedValue({ document: doc(), duplicate: true })
    expect(await uploadDocument(ADMIN, pdf())).toMatchObject({ status: 'duplicate', chunks: 12 })
    expect(JSON.parse(state.audit[0]!.data['detail'] as string)).toMatchObject({ duplicate: true })
  })

  it('audits a refused upload and raises the error', async () => {
    const refused = Object.assign(new Error('The service could not process the request'), {
      code: 'invalid_request',
    })
    core.uploadTeamDocument.mockRejectedValue(refused)
    await expect(uploadDocument(ADMIN, pdf())).rejects.toBe(refused)
    expect(actions()).toEqual(['document.upload_failed'])
    expect(JSON.parse(state.audit[0]!.data['detail'] as string)).toEqual({
      bytes: 28,
      errorCode: 'invalid_request',
    })
  })

  it('never puts the token or file content in an audit entry', async () => {
    core.uploadTeamDocument.mockResolvedValue({ document: doc({ status: 'pending' }), duplicate: false })
    await uploadDocument(ADMIN, pdf())
    const stored = JSON.stringify(state.audit)
    expect(stored).not.toContain('admin-access-token')
    expect(stored).not.toContain('SECRET-FILE-CONTENT')
  })

  it('refuses to clear what core-api cannot clear, rather than emptying the old index', async () => {
    await expect(clearDocumentIndex(ADMIN)).rejects.toMatchObject({ code: 'conflict' })
    await expect(clearAnswerCache(ADMIN)).rejects.toMatchObject({ code: 'conflict' })
    expect(state.rag).toEqual([])
    expect(state.audit).toEqual([])
  })
})
