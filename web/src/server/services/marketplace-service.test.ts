// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

interface StoredInstall {
  id: string
  kind: string
  name: string
  version: string
  description: string
  permissionsJson: string
  source: string
  sha256: string
  signatureScheme: string
  signerKeyId: string
  approvedBy: string
  approvedAt: Date
  status: string
  updatedAt: Date
}

const state = vi.hoisted(() => ({
  rows: [] as StoredInstall[],
  audit: [] as Array<{ data: Record<string, unknown> }>,
  failAudit: false,
}))

vi.mock('@/server/http', () => {
  class ApiError extends Error {
    constructor(
      readonly code: string,
      message: string,
    ) {
      super(message)
      this.name = 'ApiError'
    }
  }
  return {
    ApiError,
    notFound: (what = 'Resource') => new ApiError('not_found', `${what} not found`),
    badRequest: (message: string) => new ApiError('invalid_request', message),
  }
})

vi.mock('@/lib/db', () => {
  const pluginInstall = {
    findMany: async ({ where }: { where?: { status?: string } } = {}) =>
      state.rows
        .filter((r) => (!where?.status ? true : r.status === where.status))
        .map((r) => ({ ...r })),
    findUnique: async ({ where }: { where: { id: string } }) => {
      const found = state.rows.find((r) => r.id === where.id)
      return found ? { ...found } : null
    },
    upsert: async ({
      where,
      create,
      update,
    }: {
      where: { id: string }
      create: Omit<StoredInstall, 'updatedAt'>
      update: Partial<Omit<StoredInstall, 'id' | 'updatedAt'>>
    }) => {
      const now = new Date('2026-12-25T17:30:00.000Z')
      const idx = state.rows.findIndex((r) => r.id === where.id)
      if (idx === -1) {
        const created: StoredInstall = { ...create, updatedAt: now }
        state.rows.push(created)
        return { ...created }
      }
      const updated: StoredInstall = { ...state.rows[idx]!, ...update, updatedAt: now }
      state.rows[idx] = updated
      return { ...updated }
    },
    update: async ({
      where,
      data,
    }: {
      where: { id: string }
      data: Partial<Omit<StoredInstall, 'id' | 'updatedAt'>>
    }) => {
      const idx = state.rows.findIndex((r) => r.id === where.id)
      if (idx === -1) throw new Error('record not found')
      const updated: StoredInstall = {
        ...state.rows[idx]!,
        ...data,
        updatedAt: new Date('2026-12-25T17:35:00.000Z'),
      }
      state.rows[idx] = updated
      return { ...updated }
    },
  }

  const auditEvent = {
    create: async (args: { data: Record<string, unknown> }) => {
      if (state.failAudit) throw new Error('audit unavailable')
      state.audit.push(args)
    },
  }

  const db = {
    pluginInstall,
    auditEvent,
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
      const rowsBefore = state.rows.map((r) => ({ ...r }))
      const auditBefore = state.audit.length
      try {
        return await fn({ pluginInstall, auditEvent })
      } catch (error) {
        state.rows = rowsBefore
        state.audit.length = auditBefore
        throw error
      }
    },
  }

  return { db }
})

import {
  installMarketplacePluginSchema,
  uninstallMarketplacePluginSchema,
} from '@/lib/validations/marketplace'
import {
  getMarketplaceSnapshot,
  installMarketplacePlugin,
  uninstallMarketplacePlugin,
} from '@/server/services/marketplace-service'

const ADMIN = { id: 'admin-1', email: 'admin@example.test' }

const SIGNED_ENTRY = {
  kind: 'tool',
  name: 'citation_audit',
  version: '1.2.0',
  description: 'Audits grounded citations inside answers.',
  permissions: ['network:read', 'rag:read'],
  wheel: 'citation_audit-1.2.0-py3-none-any.whl',
  sha256: 'a'.repeat(64),
  signature: 'sig-base64-ed25519',
  signatureScheme: 'ed25519',
  signerKeyId: 'ldk-release-2026',
  source: 'local',
}

const UNSIGNED_ENTRY = {
  kind: 'loader',
  name: 'draft_notes',
  version: '0.1.0',
  description: 'Draft loader without a valid signature.',
  permissions: ['fs:read'],
  wheel: 'draft_notes-0.1.0-py3-none-any.whl',
  sha256: 'b'.repeat(64),
  signature: null,
  signatureScheme: 'ed25519',
  signerKeyId: 'ldk-release-2026',
  source: 'local',
}

let tempDir: string
let catalogPath: string

function writeCatalog(payload: unknown): string {
  writeFileSync(catalogPath, JSON.stringify(payload), 'utf8')
  return catalogPath
}

beforeEach(() => {
  state.rows = []
  state.audit = []
  state.failAudit = false
  tempDir = mkdtempSync(join(tmpdir(), 'ldk-marketplace-test-'))
  catalogPath = join(tempDir, 'index.json')
  writeCatalog({ entries: [SIGNED_ENTRY, UNSIGNED_ENTRY] })
})

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true })
  delete process.env.SOVEREIGN_MODE
})

describe('marketplace validation schemas', () => {
  it('accepts valid install and uninstall payloads', () => {
    expect(
      installMarketplacePluginSchema.parse({
        kind: 'tool',
        name: 'citation_audit',
        version: '1.2.0',
        approvedPermissions: ['network:read'],
        acknowledgeUnsandboxed: true,
      }),
    ).toMatchObject({ kind: 'tool', name: 'citation_audit', acknowledgeUnsandboxed: true })

    expect(
      uninstallMarketplacePluginSchema.parse({
        kind: 'tool',
        name: 'citation_audit',
      }),
    ).toEqual({ kind: 'tool', name: 'citation_audit' })
  })

  it('rejects missing unsandboxed acknowledgment or extra properties', () => {
    expect(
      installMarketplacePluginSchema.safeParse({
        kind: 'tool',
        name: 'citation_audit',
        version: '1.2.0',
        approvedPermissions: [],
        acknowledgeUnsandboxed: false,
      }).success,
    ).toBe(false)

    expect(
      uninstallMarketplacePluginSchema.safeParse({
        kind: 'tool',
        name: 'citation_audit',
        extra: true,
      }).success,
    ).toBe(false)
  })
})

describe('marketplace-service', () => {
  it('returns graceful empty snapshot with warning when catalog file is missing', async () => {
    const missing = join(tempDir, 'does-not-exist.json')
    const snapshot = await getMarketplaceSnapshot({ catalogPath: missing, sovereignMode: true })

    expect(snapshot.entries).toEqual([])
    expect(snapshot.installed).toEqual([])
    expect(snapshot.sovereignMode).toBe(true)
    expect(snapshot.registrySource).toBe('local')
    expect(snapshot.warning).toBeTruthy()
  })

  it('marks entries signed only when sha256, signature, scheme, and signerKeyId are all present', async () => {
    writeCatalog({
      entries: [
        SIGNED_ENTRY,
        UNSIGNED_ENTRY,
        {
          ...SIGNED_ENTRY,
          name: 'bad_scheme',
          signatureScheme: 'rsa-sha1',
        },
        {
          ...SIGNED_ENTRY,
          name: 'empty_signer',
          signerKeyId: '   ',
        },
      ],
    })

    const snapshot = await getMarketplaceSnapshot({ catalogPath, sovereignMode: true })
    const byName = new Map(snapshot.entries.map((entry) => [entry.name, entry]))

    expect(byName.get('citation_audit')?.signed).toBe(true)
    expect(byName.get('draft_notes')?.signed).toBe(false)
    expect(byName.get('bad_scheme')?.signed).toBe(false)
    expect(byName.get('empty_signer')?.signed).toBe(false)
  })

  it('refuses installing an unsigned catalog entry', async () => {
    await expect(
      installMarketplacePlugin(
        ADMIN,
        {
          kind: 'loader',
          name: 'draft_notes',
          version: '0.1.0',
          approvedPermissions: ['fs:read'],
          acknowledgeUnsandboxed: true,
        },
        { catalogPath, sovereignMode: true },
      ),
    ).rejects.toMatchObject({ code: 'conflict' })

    expect(state.rows).toHaveLength(0)
    expect(state.audit).toHaveLength(0)
  })

  it('refuses installing when declared permissions are not all approved', async () => {
    await expect(
      installMarketplacePlugin(
        ADMIN,
        {
          kind: 'tool',
          name: 'citation_audit',
          version: '1.2.0',
          approvedPermissions: ['network:read'],
          acknowledgeUnsandboxed: true,
        },
        { catalogPath, sovereignMode: true },
      ),
    ).rejects.toMatchObject({ code: 'invalid_request', message: expect.stringContaining('rag:read') })

    expect(state.rows).toHaveLength(0)
    expect(state.audit).toHaveLength(0)
  })

  it('refuses installing without unsandboxed acknowledgment', async () => {
    await expect(
      installMarketplacePlugin(
        ADMIN,
        {
          kind: 'tool',
          name: 'citation_audit',
          version: '1.2.0',
          approvedPermissions: ['network:read', 'rag:read'],
          acknowledgeUnsandboxed: false as unknown as true,
        },
        { catalogPath, sovereignMode: true },
      ),
    ).rejects.toMatchObject({ code: 'invalid_request' })

    expect(state.rows).toHaveLength(0)
    expect(state.audit).toHaveLength(0)
  })

  it('refuses remote source when sovereign mode is enabled', async () => {
    await expect(
      installMarketplacePlugin(
        ADMIN,
        {
          kind: 'tool',
          name: 'citation_audit',
          version: '1.2.0',
          approvedPermissions: ['network:read', 'rag:read'],
          acknowledgeUnsandboxed: true,
          source: 'remote',
        },
        { catalogPath, sovereignMode: true },
      ),
    ).rejects.toMatchObject({ code: 'forbidden' })

    expect(state.rows).toHaveLength(0)
    expect(state.audit).toHaveLength(0)
  })

  it('installs a valid signed entry, merges snapshot state, and writes an audit event', async () => {
    const installed = await installMarketplacePlugin(
      ADMIN,
      {
        kind: 'tool',
        name: 'citation_audit',
        version: '1.2.0',
        approvedPermissions: ['network:read', 'rag:read'],
        acknowledgeUnsandboxed: true,
      },
      { catalogPath, sovereignMode: true },
    )

    expect(installed).toMatchObject({
      id: 'tool.citation_audit',
      kind: 'tool',
      name: 'citation_audit',
      version: '1.2.0',
      permissions: ['network:read', 'rag:read'],
      source: 'local',
      sha256: SIGNED_ENTRY.sha256,
      signatureScheme: 'ed25519',
      signerKeyId: 'ldk-release-2026',
      approvedBy: ADMIN.email,
      status: 'installed',
    })

    expect(state.audit).toHaveLength(1)
    expect(state.audit[0]?.data).toMatchObject({
      actorId: ADMIN.id,
      actorEmail: ADMIN.email,
      action: 'marketplace.plugin_installed',
      target: 'plugin:tool.citation_audit',
    })
    expect(JSON.parse(String(state.audit[0]?.data.detail))).toEqual({
      kind: 'tool',
      name: 'citation_audit',
      version: '1.2.0',
      permissions: ['network:read', 'rag:read'],
      signatureScheme: 'ed25519',
      signerKeyId: 'ldk-release-2026',
      sha256: SIGNED_ENTRY.sha256,
      source: 'local',
    })

    const snapshot = await getMarketplaceSnapshot({ catalogPath, sovereignMode: true })
    const entry = snapshot.entries.find((item) => item.id === 'tool.citation_audit')
    expect(entry?.installed).toBe(true)
    expect(entry?.installedVersion).toBe('1.2.0')
    expect(entry?.approvedBy).toBe(ADMIN.email)
    expect(snapshot.installed).toHaveLength(1)
  })

  it('rolls back install when audit write fails', async () => {
    state.failAudit = true
    await expect(
      installMarketplacePlugin(
        ADMIN,
        {
          kind: 'tool',
          name: 'citation_audit',
          version: '1.2.0',
          approvedPermissions: ['network:read', 'rag:read'],
          acknowledgeUnsandboxed: true,
        },
        { catalogPath, sovereignMode: true },
      ),
    ).rejects.toThrow('audit unavailable')

    expect(state.rows).toHaveLength(0)
  })

  it('uninstalls an installed plugin with audit event and returns not_found when absent', async () => {
    await expect(
      uninstallMarketplacePlugin(ADMIN, { kind: 'tool', name: 'citation_audit' }),
    ).rejects.toMatchObject({ code: 'not_found' })

    await installMarketplacePlugin(
      ADMIN,
      {
        kind: 'tool',
        name: 'citation_audit',
        version: '1.2.0',
        approvedPermissions: ['network:read', 'rag:read'],
        acknowledgeUnsandboxed: true,
      },
      { catalogPath, sovereignMode: true },
    )

    await uninstallMarketplacePlugin(ADMIN, { kind: 'tool', name: 'citation_audit' })

    expect(state.rows[0]?.status).toBe('removed')
    expect(state.audit).toHaveLength(2)
    expect(state.audit[1]?.data).toMatchObject({
      actorId: ADMIN.id,
      actorEmail: ADMIN.email,
      action: 'marketplace.plugin_uninstalled',
      target: 'plugin:tool.citation_audit',
    })

    // Already removed -> not found
    await expect(
      uninstallMarketplacePlugin(ADMIN, { kind: 'tool', name: 'citation_audit' }),
    ).rejects.toMatchObject({ code: 'not_found' })
  })
})
