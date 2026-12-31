/// <reference types="vite/client" />
// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * The exit criterion of #17: every admin API refuses non-admins on the
 * server. Route files are discovered, not listed, so a new admin route is
 * covered the moment it exists.
 */

const state = vi.hoisted(() => ({
  session: null as { user: { id: string; email: string } } | null,
  roles: { 'admin-1': 'admin', 'user-1': 'user', 'viewer-1': 'viewer' } as Record<string, string>,
}))

vi.mock('@/lib/auth', () => ({ auth: async () => state.session }))
vi.mock('@/lib/db', () => ({
  db: {
    user: {
      findUnique: async ({ where }: { where: { id: string } }) =>
        state.roles[where.id] ? { role: state.roles[where.id] } : null,
    },
  },
}))

const service = vi.hoisted(() => ({
  listUsers: vi.fn(async () => []),
  setUserRole: vi.fn(async () => ({ id: 'user-1', role: 'viewer' })),
  getHealth: vi.fn(async () => ({ checks: [] })),
  getOverview: vi.fn(async () => ({ counts: {}, activity: [], recentUsers: [] })),
  listAllApiKeys: vi.fn(async () => []),
  revokeAnyApiKey: vi.fn(async () => undefined),
  getDocumentStats: vi.fn(async () => ({})),
  uploadDocument: vi.fn(async () => ({ filename: 'a.pdf', chunks: 1, cacheCleared: 0 })),
  clearDocumentIndex: vi.fn(async () => ({ cacheCleared: 0 })),
  removeDocument: vi.fn(async () => ({ title: 'a.pdf' })),
  getAdminDocumentChunks: vi.fn(async () => ({ documentId: 'd1', title: 'a.pdf', total: 0, limit: 50, offset: 0, chunks: [] })),
  openAdminDocumentEvents: vi.fn(async () => new Response('event: documents\ndata: {"data":[]}\n\n', { status: 200 })),
  clearAnswerCache: vi.fn(async () => 0),
  listIngestionJobs: vi.fn(async () => []),
  getPluginInventory: vi.fn(async () => ({ plugins: [], unreachable: [] })),
  getRuntimeConfig: vi.fn(async () => ({ rateLimits: [] })),
  updateAdminRateLimits: vi.fn(async () => []),
}))
const audit = vi.hoisted(() => ({
  AUDIT_ACTIONS: ['user.role_changed', 'api_key.revoked', 'document.uploaded', 'cache.cleared'],
  listAuditEvents: vi.fn(async () => ({ events: [], nextBefore: null })),
}))
const sso = vi.hoisted(() => ({
  getAdminSsoProviders: vi.fn(async () => []),
  updateSsoProvider: vi.fn(async () => ({ id: 'github', enabled: true })),
}))
const observability = vi.hoisted(() => ({
  getUsage: vi.fn(async () => ({ answers: 0 })),
  listRequests: vi.fn(async () => ({ rows: [], nextCursor: null })),
  getRequest: vi.fn(async () => ({ id: 'ckabcdefghij0123456789' })),
}))
const pluginSettings = vi.hoisted(() => ({
  updatePluginSetting: vi.fn(async () => ({ id: 'core-api:chunker:fixed', enabled: false })),
}))
const marketplaceService = vi.hoisted(() => ({
  getMarketplaceSnapshot: vi.fn(async () => ({
    sovereignMode: true,
    registrySource: 'local',
    signerKeyId: null,
    entries: [],
    installed: [],
    warning: null,
  })),
  installMarketplacePlugin: vi.fn(async () => ({ id: 'loader.example_docx', status: 'installed' })),
  uninstallMarketplacePlugin: vi.fn(async () => undefined),
}))
const brandingService = vi.hoisted(() => ({
  getAdminBrandingSettings: vi.fn(async () => ({ effective: {}, overrides: {}, defaults: {} })),
  updateBrandingSettings: vi.fn(async () => ({ effective: {}, overrides: {}, defaults: {} })),
  resetBrandingSettings: vi.fn(async () => ({ effective: {}, overrides: {}, defaults: {} })),
  uploadBrandingLogo: vi.fn(async () => ({ effective: {}, overrides: {}, defaults: {} })),
  removeBrandingLogo: vi.fn(async () => ({ effective: {}, overrides: {}, defaults: {} })),
}))
vi.mock('@/server/audit', () => audit)
vi.mock('@/server/branding', () => brandingService)
vi.mock('@/server/services/observability-service', () => observability)
vi.mock('@/server/services/admin-service', () => service)
vi.mock('@/server/services/sso-service', () => sso)
vi.mock('@/server/services/plugin-settings-service', () => pluginSettings)
vi.mock('@/server/services/marketplace-service', () => marketplaceService)

type Handler = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>

const routes = import.meta.glob<Record<string, unknown>>('/src/app/api/admin/**/route.ts', {
  eager: true,
})
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const

const handlers = Object.entries(routes).flatMap(([file, module]) =>
  METHODS.filter((method) => typeof module[method] === 'function').map((method) => ({
    name: `${method} ${file.replace('/src/app', '').replace('/route.ts', '')}`,
    method,
    call: module[method] as Handler,
  })),
)

function invoke(handler: (typeof handlers)[number]) {
  const init: RequestInit = { method: handler.method }
  if (handler.name === 'POST /api/admin/documents') {
    const form = new FormData()
    form.append('file', new File(['%PDF-1.7'], 'a.pdf', { type: 'application/pdf' }))
    init.body = form
  } else if (handler.name === 'PUT /api/admin/branding/logo') {
    const form = new FormData()
    form.append('file', new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])], 'logo.png', { type: 'image/png' }))
    init.body = form
  } else if (handler.method !== 'GET') {
    init.body = JSON.stringify(
      handler.name === 'PATCH /api/admin/sso'
        ? { id: 'github', enabled: true, clientId: 'test-client', clientSecret: 'test-secret' }
        : handler.name === 'PUT /api/admin/branding'
          ? { appName: 'Acme AI' }
          : handler.name === 'PUT /api/admin/rate-limits'
          ? { buckets: { chat: { limit: 60, windowSeconds: 60 } } }
          : handler.name === 'PATCH /api/admin/plugins'
            ? { service: 'core-api', kind: 'chunker', name: 'fixed', enabled: false }
            : handler.name === 'POST /api/admin/marketplace'
              ? {
                  kind: 'loader',
                  name: 'example_docx',
                  version: '0.1.0',
                  approvedPermissions: ['filesystem'],
                  acknowledgeUnsandboxed: true,
                }
              : handler.name === 'DELETE /api/admin/marketplace'
                ? { kind: 'loader', name: 'example_docx' }
                : { role: 'viewer' },
    )
    init.headers = { 'Content-Type': 'application/json' }
  }
  return handler.call(new Request('http://app.test/api/admin', init), {
    params: Promise.resolve({
      userId: 'user-1',
      keyId: 'key-1',
      id: handler.name.includes('/observability/') ? 'ckabcdefghij0123456789' : '0b9d7c1e-0000-4000-8000-000000000001',
    }),
  })
}

function signIn(id: string | null) {
  state.session = id ? { user: { id, email: `${id}@example.test` } } : null
}

beforeEach(() => {
  vi.clearAllMocks()
  signIn(null)
})

describe('admin API routes', () => {
  it('are discovered', () => {
    expect(handlers.map((h) => h.name).sort()).toEqual([
      'DELETE /api/admin/api-keys/[keyId]',
      'DELETE /api/admin/branding',
      'DELETE /api/admin/branding/logo',
      'DELETE /api/admin/documents/[id]',
      'DELETE /api/admin/marketplace',
      'GET /api/admin/api-keys',
      'GET /api/admin/audit',
      'GET /api/admin/branding',
      'GET /api/admin/documents',
      'GET /api/admin/documents/[id]/chunks',
      'GET /api/admin/documents/events',
      'GET /api/admin/documents/jobs',
      'GET /api/admin/health',
      'GET /api/admin/marketplace',
      'GET /api/admin/observability/requests',
      'GET /api/admin/observability/requests/[id]',
      'GET /api/admin/observability/usage',
      'GET /api/admin/overview',
      'GET /api/admin/plugins',
      'GET /api/admin/rate-limits',
      'GET /api/admin/sso',
      'GET /api/admin/users',
      'PATCH /api/admin/plugins',
      'PATCH /api/admin/sso',
      'PATCH /api/admin/users/[userId]',
      'POST /api/admin/cache/clear',
      'POST /api/admin/documents',
      'POST /api/admin/documents/clear',
      'POST /api/admin/marketplace',
      'PUT /api/admin/branding',
      'PUT /api/admin/branding/logo',
      'PUT /api/admin/rate-limits',
    ])
  })

  it.each(handlers.map((h) => [h.name, h] as const))('%s: 401 without a session', async (_, h) => {
    expect((await invoke(h)).status).toBe(401)
  })

  it.each(handlers.map((h) => [h.name, h] as const))(
    '%s: 403 for a user and a viewer, and nothing runs',
    async (_, h) => {
      for (const id of ['user-1', 'viewer-1']) {
        signIn(id)
        const res = await invoke(h)
        expect(res.status).toBe(403)
        expect(((await res.json()) as { error: { code: string } }).error.code).toBe('forbidden')
      }
      for (const fn of [
        ...Object.values(service),
        audit.listAuditEvents,
        ...Object.values(sso),
        ...Object.values(observability),
        ...Object.values(pluginSettings),
        ...Object.values(marketplaceService),
        ...Object.values(brandingService),
      ]) {
        expect(fn).not.toHaveBeenCalled()
      }
    },
  )

  it.each(handlers.map((h) => [h.name, h] as const))('%s: allowed for an admin', async (_, h) => {
    signIn('admin-1')
    const res = await invoke(h)
    expect(res.ok, `status ${res.status}`).toBe(true)
  })

  it('rejects unknown SSO provider IDs before applying settings', async () => {
    signIn('admin-1')
    const patch = handlers.find((h) => h.name === 'PATCH /api/admin/sso')!
    const res = await patch.call(
      new Request('http://app.test/api/admin/sso', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'credentials', enabled: false }),
      }),
      { params: Promise.resolve({}) },
    )
    expect(res.status).toBe(400)
    expect(sso.updateSsoProvider).not.toHaveBeenCalled()
  })

  it('rejects a malformed audit filter or cursor before querying', async () => {
    signIn('admin-1')
    const audit_ = handlers.find((h) => h.name === 'GET /api/admin/audit')!
    for (const query of ['prefix=evil.', 'prefix=user', 'before=../../etc', 'before=x']) {
      const res = await audit_.call(new Request(`http://app.test/api/admin/audit?${query}`), {
        params: Promise.resolve({}),
      })
      expect(res.status, query).toBe(400)
    }
    expect(audit.listAuditEvents).not.toHaveBeenCalled()

    const ok = await audit_.call(
      new Request('http://app.test/api/admin/audit?prefix=user.&before=abcdefghij1234'),
      { params: Promise.resolve({}) },
    )
    expect(ok.status).toBe(200)
    expect(audit.listAuditEvents).toHaveBeenCalledWith({ prefix: 'user.', before: 'abcdefghij1234' })
  })

  it('validates observability queries before reading anything', async () => {
    signIn('admin-1')
    const list = handlers.find((h) => h.name === 'GET /api/admin/observability/requests')!
    for (const query of ['range=1y', 'flag=bogus', 'rating=meh', 'cursor=../x', 'review=maybe']) {
      const res = await list.call(new Request(`http://app.test/api/admin/observability/requests?${query}`), {
        params: Promise.resolve({}),
      })
      expect(res.status, query).toBe(400)
    }
    expect(observability.listRequests).not.toHaveBeenCalled()

    const ok = await list.call(
      new Request('http://app.test/api/admin/observability/requests?flag=slow&review=1&cursor=ckabcdefghij0123456789'),
      { params: Promise.resolve({}) },
    )
    expect(ok.status).toBe(200)
    expect(observability.listRequests).toHaveBeenCalledWith({
      range: '7d',
      flag: 'slow',
      review: true,
      cursor: 'ckabcdefghij0123456789',
    })

    const detail = handlers.find((h) => h.name === 'GET /api/admin/observability/requests/[id]')!
    await detail.call(new Request('http://app.test/x'), { params: Promise.resolve({ id: 'ckabcdefghij0123456789' }) })
    expect(observability.getRequest).toHaveBeenCalledWith(
      { id: 'admin-1', email: 'admin-1@example.test' },
      'ckabcdefghij0123456789',
    )
  })

  it('refuses an upload that is not a PDF before calling the rag-service', async () => {
    signIn('admin-1')
    const upload = handlers.find((h) => h.name === 'POST /api/admin/documents')!
    const form = new FormData()
    form.append('file', new File(['hello'], 'notes.txt', { type: 'text/plain' }))
    const res = await upload.call(
      new Request('http://app.test/api/admin/documents', { method: 'POST', body: form }),
      { params: Promise.resolve({}) },
    )
    expect(res.status).toBe(400)
    expect(service.uploadDocument).not.toHaveBeenCalled()
  })

  it('refuses a spoofed PDF without %PDF- magic bytes before forwarding', async () => {
    signIn('admin-1')
    const upload = handlers.find((h) => h.name === 'POST /api/admin/documents')!
    const form = new FormData()
    form.append('file', new File(['not really a pdf'], 'fake.pdf', { type: 'application/pdf' }))
    const res = await upload.call(
      new Request('http://app.test/api/admin/documents', { method: 'POST', body: form }),
      { params: Promise.resolve({}) },
    )
    expect(res.status).toBe(400)
    expect(service.uploadDocument).not.toHaveBeenCalled()
  })

  it('refuses a document id that is not a UUID before calling core-api', async () => {
    signIn('admin-1')
    const remove = handlers.find((h) => h.name === 'DELETE /api/admin/documents/[id]')!
    const res = await remove.call(new Request('http://app.test/api/admin', { method: 'DELETE' }), {
      params: Promise.resolve({ id: '../workspaces' }),
    })
    expect(res.status).toBe(400)
    expect(service.removeDocument).not.toHaveBeenCalled()
  })

  it('reads the role from the database, not the session', async () => {
    signIn('admin-1')
    state.roles['admin-1'] = 'user'
    const users = handlers.find((h) => h.name === 'GET /api/admin/users')!
    expect((await invoke(users)).status).toBe(403)
    state.roles['admin-1'] = 'admin'
  })
})
