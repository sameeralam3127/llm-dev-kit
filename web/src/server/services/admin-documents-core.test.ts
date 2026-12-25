// @vitest-environment node
// The admin documents page in the lite profile: CORE_API_URL is set, so
// documents go to core-api's shared team workspace, never to the rag-service.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Placeholders, not credentials: every service here is mocked.
const stub = vi.hoisted(() => ({ bearer: 'stub-admin-bearer', serviceCredential: 'stub-web-service-credential' }))

const state = vi.hoisted(() => ({
  audit: [] as Array<{ data: Record<string, unknown> }>,
  jobs: 0,
  rag: [] as string[],
}))

const plugins = vi.hoisted(() => ({ listCorePlugins: vi.fn() }))
const core = vi.hoisted(() => ({
  listTeamDocuments: vi.fn(),
  listTeamIngestionJobs: vi.fn(),
  uploadTeamDocument: vi.fn(),
  removeTeamDocument: vi.fn(),
}))

const llm = vi.hoisted(() => {
  const listModels = vi.fn()
  return {
    listModels,
    backendOptions: vi.fn(async () => ({ authorization: stub.bearer, workspaceId: 'ws-team' })),
    getChatProvider: () => ({ listModels }),
  }
})
const coreHealth = vi.hoisted(() => ({ up: true }))

vi.mock('@/lib/env', () => ({
  getEnv: () => ({
    CORE_API_URL: 'http://core-api.test:8030',
    WEB_SERVICE_TOKEN: stub.serviceCredential,
    RAG_SERVICE_URL: 'http://rag.test',
    LLM_SERVICE_URL: 'http://llm.test',
  }),
}))
vi.mock('@/lib/llm', () => llm)
vi.mock('@/server/core-api/documents', () => core)
vi.mock('@/server/core-api/plugins', () => plugins)
vi.mock('@/server/identity/sso-providers', () => ({ getSsoProviders: async () => [] }))
vi.mock('@/server/identity/tokens', () => ({
  mintAccessToken: vi.fn(async () => ({ token: stub.bearer, expiresIn: 300 })),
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
    pluginSetting: { findMany: async () => [] },
    auditEvent: { create: async (args: { data: Record<string, unknown> }) => void state.audit.push(args) },
    ingestionJob: {
      create: async () => {
        state.jobs += 1
        return { id: 'job-1' }
      },
      update: async () => undefined,
    },
    user: { count: async () => 3 },
    chat: { count: async () => 5 },
    apiKey: { count: async () => 1 },
    signingKey: { findFirst: async () => ({ createdAt: new Date() }) },
  },
}))

import {
  clearAnswerCache,
  clearDocumentIndex,
  getConfig,
  getDocumentStats,
  getHealth,
  getPluginInventory,
  removeDocument,
  uploadDocument,
} from '@/server/services/admin-service'

const ADMIN = { id: 'admin-1', email: 'admin@example.test' }
const CALLER = { baseUrl: 'http://core-api.test:8030', token: stub.bearer, workspaceId: 'ws-team' }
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
  core.removeTeamDocument.mockReset()
  llm.backendOptions.mockClear()
  llm.listModels.mockReset()
  coreHealth.up = true
  // core-api answers its health check; any call to the rag-service or the
  // model service in this profile is a bug.
  vi.stubGlobal('fetch', async (url: string) => {
    if (url === 'http://core-api.test:8030/health') {
      if (!coreHealth.up) throw new TypeError('fetch failed')
      return Response.json({ status: 'ok', service: 'core-api' })
    }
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
    expect(stored).not.toContain(stub.bearer)
    expect(stored).not.toContain('SECRET-FILE-CONTENT')
  })

  it('refuses to clear what core-api cannot clear, rather than emptying the old index', async () => {
    await expect(clearDocumentIndex(ADMIN)).rejects.toMatchObject({ code: 'conflict' })
    await expect(clearAnswerCache(ADMIN)).rejects.toMatchObject({ code: 'conflict' })
    expect(state.rag).toEqual([])
    expect(state.audit).toEqual([])
  })
})

describe('removing a document with core-api', () => {
  it("removes it in the team workspace as the admin, and audits it by title", async () => {
    core.removeTeamDocument.mockResolvedValue({ title: 'handbook.pdf' })

    expect(await removeDocument(ADMIN, 'd1')).toEqual({ title: 'handbook.pdf' })

    expect(core.removeTeamDocument).toHaveBeenCalledWith('d1', CALLER)
    expect(actions()).toEqual(['document.deleted'])
    expect(state.audit[0]!.data).toMatchObject({ target: 'handbook.pdf' })
    expect(JSON.parse(state.audit[0]!.data['detail'] as string)).toEqual({ documentId: 'd1' })
  })

  it('records nothing when core-api refuses', async () => {
    core.removeTeamDocument.mockRejectedValue(Object.assign(new Error('nope'), { code: 'not_found' }))
    await expect(removeDocument(ADMIN, 'd1')).rejects.toMatchObject({ code: 'not_found' })
    expect(state.audit).toEqual([])
  })
})

describe('health with core-api', () => {
  const byName = (checks: Array<{ name: string }>) => Object.fromEntries(checks.map((c) => [c.name, c]))

  it('checks core-api, its models and the team documents, never the rag-service', async () => {
    llm.listModels.mockResolvedValue([{ id: 'llama3.1' }, { id: 'nomic-embed-text' }])
    core.listTeamDocuments.mockResolvedValue([
      doc(),
      doc({ id: 'd2', status: 'failed', chunks: 0, error: 'Document processing failed' }),
    ])

    const health = await getHealth(ADMIN.id)
    const checks = byName(health.checks)

    expect(Object.keys(checks)).toEqual([
      'Web app',
      'core-api',
      'Observability',
      'Models',
      'Document index',
      'Answer cache',
      'Single sign-on',
      'Signing key',
    ])
    expect(checks['core-api']).toMatchObject({ status: 'ok' })
    expect(checks['Observability']).toMatchObject({ status: 'off' })
    expect(checks['Models']).toMatchObject({ status: 'ok', detail: '2 models through model-gateway' })
    expect(checks['Document index']).toMatchObject({
      status: 'degraded',
      detail: '12 chunks from 1 document; 1 failed',
    })
    expect(checks['Answer cache']).toMatchObject({ status: 'off' })
    expect(health.counts.indexedChunks).toBe(12)
    expect(state.rag).toEqual([])
  })

  it('says which part is down', async () => {
    coreHealth.up = false
    llm.listModels.mockRejectedValue(new Error('down'))
    core.listTeamDocuments.mockRejectedValue(new Error('down'))

    const checks = byName((await getHealth(ADMIN.id)).checks)

    expect(checks['core-api']).toMatchObject({ status: 'down', detail: 'Unreachable' })
    expect(checks['Models']).toMatchObject({ status: 'down' })
    expect(checks['Document index']).toMatchObject({ status: 'down' })
  })

  it('shows the team workspace being refused, not a crash, when the web app cannot act there', async () => {
    llm.backendOptions.mockRejectedValueOnce(Object.assign(new Error('refused'), { code: 'upstream_error' }))
    const checks = byName((await getHealth(ADMIN.id)).checks)
    expect(checks['core-api']).toMatchObject({ status: 'ok' })
    expect(checks['Models']).toMatchObject({ status: 'down' })
    expect(checks['Document index']).toMatchObject({
      status: 'down',
      detail: 'core-api refused the web app; check WEB_SERVICE_TOKEN',
    })
  })

  it('lists core-api as the service the settings page points at', () => {
    expect(getConfig().services).toEqual([{ name: 'core-api', url: 'http://core-api.test:8030' }])
  })
})

describe('plugins with core-api', () => {
  it("lists core-api's plugins, and never asks llm-service or rag-service", async () => {
    plugins.listCorePlugins.mockResolvedValue([
      { kind: 'auth', name: 'local', version: '1.0.0', enabled: true, description: 'Web app tokens', permissions: ['network'] },
    ])

    const inventory = await getPluginInventory(ADMIN)

    expect(plugins.listCorePlugins).toHaveBeenCalledWith(CALLER)
    expect(inventory).toEqual({
      plugins: [expect.objectContaining({ service: 'core-api', kind: 'auth', name: 'local', enabled: true })],
      unreachable: [],
    })
    expect(state.rag).toEqual([])
  })

  it('names core-api as unreachable when it is', async () => {
    plugins.listCorePlugins.mockRejectedValue(new Error('down'))
    expect(await getPluginInventory(ADMIN)).toEqual({ plugins: [], unreachable: ['core-api'] })
    expect(state.rag).toEqual([])
  })
})
