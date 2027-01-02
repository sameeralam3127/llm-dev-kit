// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  users: [] as Array<{ id: string; role: string; createdAt: Date }>,
  audit: [] as Array<{ data: Record<string, unknown> }>,
  failAudit: false,
  env: {
    ALLOW_REGISTRATION: true,
    DEFAULT_MODEL: 'llama3.1',
    IDENTITY_ISSUER: 'llm-dev-kit-web',
    IDENTITY_AUDIENCE: 'llm-dev-kit',
    RAG_SERVICE_URL: 'http://rag.test',
    LLM_SERVICE_URL: 'http://llm.test',
    CORE_API_URL: undefined as string | undefined,
    RETENTION_CHAT_DAYS: 0,
    SHARE_LINK_TTL_DAYS: 0,
    API_KEY_MAX_AGE_DAYS: 0,
  },
}))

const coreMocks = vi.hoisted(() => ({
  listModels: vi.fn(),
  backendOptions: vi.fn(async () => ({ authorization: 'stub-token', workspaceId: 'ws-team' })),
  listTeamDocuments: vi.fn(async () => []),
}))

vi.mock('@/lib/env', () => ({ getEnv: () => state.env }))
vi.mock('@/lib/llm', () => ({
  backendOptions: coreMocks.backendOptions,
  getChatProvider: () => ({ listModels: coreMocks.listModels }),
}))
vi.mock('@/server/core-api/documents', () => ({
  listTeamDocuments: coreMocks.listTeamDocuments,
  removeTeamDocument: vi.fn(),
  uploadTeamDocument: vi.fn(),
}))
vi.mock('@/server/identity/sso-providers', () => ({ getSsoProviders: async () => [] }))
vi.mock('@/lib/auth', () => ({ oauthProvidersEnabled: () => ({ github: false, sso: false }) }))
vi.mock('@/server/identity/tokens', () => ({ mintAccessToken: vi.fn() }))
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
vi.mock('@/lib/db', () => {
  const user = {
    findUnique: async ({ where }: { where: { id: string } }) => {
      const row = state.users.find((u) => u.id === where.id)
      return row ? { ...row, email: `${row.id}@example.test` } : null
    },
    count: async (args?: { where?: { role: string } }) =>
      args?.where
        ? state.users.filter((u) => u.role === args.where!.role).length
        : state.users.length,
    update: async ({ where, data }: { where: { id: string }; data: { role: string } }) => {
      Object.assign(state.users.find((u) => u.id === where.id)!, data)
    },
    findMany: async () =>
      state.users.map((u) => ({
        ...u,
        name: null,
        email: `${u.id}@example.test`,
        passwordHash: 'x',
        accounts: [],
        _count: { chats: 0, apiKeys: 0 },
      })),
  }
  const auditEvent = {
    create: async (args: { data: Record<string, unknown> }) => {
      if (state.failAudit) throw new Error('audit table unavailable')
      state.audit.push(args)
    },
  }
  // A transaction that rolls back: changes are undone when the callback throws.
  const db = {
    user,
    auditEvent,
    chat: { count: async () => 0 },
    apiKey: { count: async () => 0 },
    signingKey: { findFirst: async () => ({ createdAt: new Date() }) },
    $transaction: async (fn: (tx: unknown) => unknown) => {
      const before = state.users.map((u) => ({ ...u }))
      const auditBefore = state.audit.length
      try {
        return await fn({ user, auditEvent })
      } catch (error) {
        state.users = before
        state.audit.length = auditBefore
        throw error
      }
    },
  }
  return { db }
})

import { getConfig, getHealth, setUserRole } from '@/server/services/admin-service'

const ADMIN = { id: 'boss', email: 'boss@example.test' }

beforeEach(() => {
  state.audit = []
  state.failAudit = false
  state.users = [
    { id: 'boss', role: 'admin', createdAt: new Date(1) },
    { id: 'pat', role: 'user', createdAt: new Date(2) },
  ]
})

describe('setUserRole', () => {
  it('changes a role', async () => {
    expect((await setUserRole(ADMIN, 'pat', 'viewer')).role).toBe('viewer')
  })

  it('never removes the last admin, not even at their own request', async () => {
    await expect(setUserRole(ADMIN, 'boss', 'user')).rejects.toMatchObject({ code: 'conflict' })
    expect(state.users[0]!.role).toBe('admin')
  })

  it('lets an admin step down once there is another', async () => {
    await setUserRole(ADMIN, 'pat', 'admin')
    expect((await setUserRole(ADMIN, 'boss', 'user')).role).toBe('user')
  })

  it('refuses an unknown user', async () => {
    await expect(setUserRole(ADMIN, 'ghost', 'user')).rejects.toMatchObject({ code: 'not_found' })
  })
})

describe('setUserRole audit trail', () => {
  it('records who changed whose role, from what to what', async () => {
    await setUserRole(ADMIN, 'pat', 'viewer')
    expect(state.audit).toHaveLength(1)
    expect(state.audit[0]!.data).toMatchObject({
      actorId: 'boss',
      actorEmail: 'boss@example.test',
      action: 'user.role_changed',
      target: 'user:pat',
    })
    expect(JSON.parse(state.audit[0]!.data['detail'] as string)).toEqual({
      email: 'pat@example.test',
      from: 'user',
      to: 'viewer',
    })
  })

  it('records nothing for a change that changes nothing, or one that is refused', async () => {
    await setUserRole(ADMIN, 'pat', 'user')
    await expect(setUserRole(ADMIN, 'boss', 'user')).rejects.toMatchObject({ code: 'conflict' })
    expect(state.audit).toEqual([])
  })

  it('rolls the change back when its entry cannot be written', async () => {
    state.failAudit = true
    await expect(setUserRole(ADMIN, 'pat', 'viewer')).rejects.toThrow('audit table unavailable')
    expect(state.users.find((u) => u.id === 'pat')!.role).toBe('user')
  })
})

describe('sovereignMode config and lite health', () => {
  const originalSovereignMode = process.env.SOVEREIGN_MODE

  afterEach(() => {
    state.env.CORE_API_URL = undefined
    if (originalSovereignMode === undefined) {
      delete process.env.SOVEREIGN_MODE
    } else {
      process.env.SOVEREIGN_MODE = originalSovereignMode
    }
    vi.unstubAllGlobals()
  })

  it('defaults sovereignMode to true unless SOVEREIGN_MODE is explicitly false', () => {
    delete process.env.SOVEREIGN_MODE
    expect(getConfig().sovereignMode).toBe(true)

    process.env.SOVEREIGN_MODE = 'true'
    expect(getConfig().sovereignMode).toBe(true)

    process.env.SOVEREIGN_MODE = 'false'
    expect(getConfig().sovereignMode).toBe(false)

    process.env.SOVEREIGN_MODE = ' FALSE '
    expect(getConfig().sovereignMode).toBe(false)
  })

  it('surfaces sovereign_mode and offline_ready on lite profile model checks', async () => {
    state.env.CORE_API_URL = 'http://core-api.test:8030'
    coreMocks.listModels.mockResolvedValue([{ id: 'llama3.1' }, { id: 'nomic-embed-text' }])

    const fetchMock = vi.fn(async (url: string) => {
      if (url === 'http://core-api.test:8030/health') {
        return Response.json({
          status: 'ok',
          service: 'core-api',
          sovereign_mode: true,
          offline_ready: true,
        })
      }
      return new Response('not found', { status: 404 })
    })
    vi.stubGlobal('fetch', fetchMock)
    const okHealth = await getHealth(ADMIN.id)
    expect(okHealth.checks.find((c) => c.name === 'Models')).toMatchObject({
      status: 'ok',
      detail: '2 models through model-gateway; sovereign mode on, offline ready',
    })
    expect(fetchMock).toHaveBeenCalledWith(
      'http://core-api.test:8030/health',
      expect.objectContaining({ redirect: 'error' }),
    )

    vi.stubGlobal('fetch', async (url: string) => {
      if (url === 'http://core-api.test:8030/health') {
        return Response.json({
          status: 'ok',
          service: 'core-api',
          sovereign_mode: false,
          offline_ready: false,
        })
      }
      return new Response('not found', { status: 404 })
    })
    const degradedHealth = await getHealth(ADMIN.id)
    expect(degradedHealth.checks.find((c) => c.name === 'Models')).toMatchObject({
      status: 'degraded',
      detail: '2 models through model-gateway; sovereign mode off, not offline ready',
    })
  })
})
