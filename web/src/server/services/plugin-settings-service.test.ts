// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'

interface StoredRow {
  id: string
  service: string
  kind: string
  name: string
  enabled: boolean
  configJson: string | null
  updatedAt: Date
}

const state = vi.hoisted(() => ({
  rows: [] as StoredRow[],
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
  return { ApiError }
})

vi.mock('@/lib/db', () => {
  const pluginSetting = {
    findMany: async () => state.rows.map((r) => ({ ...r })),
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
      create: Omit<StoredRow, 'updatedAt'>
      update: Partial<Omit<StoredRow, 'id' | 'updatedAt'>>
    }) => {
      const now = new Date('2026-12-25T17:00:00.000Z')
      const idx = state.rows.findIndex((r) => r.id === where.id)
      if (idx === -1) {
        const created: StoredRow = { ...create, updatedAt: now }
        state.rows.push(created)
        return { ...created }
      }
      const updated: StoredRow = { ...state.rows[idx]!, ...update, updatedAt: now }
      state.rows[idx] = updated
      return { ...updated }
    },
    deleteMany: async ({ where }: { where: { id: string } }) => {
      const before = state.rows.length
      state.rows = state.rows.filter((r) => r.id !== where.id)
      return { count: before - state.rows.length }
    },
  }

  const auditEvent = {
    create: async (args: { data: Record<string, unknown> }) => {
      if (state.failAudit) throw new Error('audit unavailable')
      state.audit.push(args)
    },
  }

  const db = {
    pluginSetting,
    auditEvent,
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
      const rowsBefore = state.rows.map((r) => ({ ...r }))
      const auditBefore = state.audit.length
      try {
        return await fn({ pluginSetting, auditEvent })
      } catch (error) {
        state.rows = rowsBefore
        state.audit.length = auditBefore
        throw error
      }
    },
  }
  return { db }
})

import { getPluginLockReason, isSecretConfigKey, pluginId } from '@/lib/plugins'
import { updatePluginSettingSchema } from '@/lib/validations/plugins'
import {
  listPluginSettings,
  mergePluginSettings,
  updatePluginSetting,
} from '@/server/services/plugin-settings-service'
import type { AdminPlugin } from '@/types/admin'

const ADMIN = { id: 'admin-1', email: 'admin@example.test' }

function makePlugin(overrides: Partial<AdminPlugin> = {}): AdminPlugin {
  return {
    service: 'llm-service',
    kind: 'provider',
    name: 'ollama',
    version: '1.0.0',
    enabled: true,
    description: 'Ollama provider',
    permissions: ['network'],
    ...overrides,
  }
}

beforeEach(() => {
  state.rows = []
  state.audit = []
  state.failAudit = false
})

describe('plugin helpers', () => {
  it('builds canonical plugin ids', () => {
    expect(pluginId('llm-service', 'provider', 'ollama')).toBe('llm-service:provider:ollama')
  })

  it('locks authentication plugins regardless of case', () => {
    expect(getPluginLockReason('auth', 'oidc')).toMatch(/Authentication plugin/i)
    expect(getPluginLockReason('AUTH', 'jwt')).toMatch(/Authentication plugin/i)
    expect(getPluginLockReason('provider', 'ollama')).toBeNull()
  })

  it('detects secret-like config keys', () => {
    for (const key of [
      'api_key',
      'apiKey',
      'api-key',
      'client_secret',
      'SECRET',
      'access_token',
      'password',
      'credential',
      'private_key',
      'privateKey',
      'auth_header',
    ]) {
      expect(isSecretConfigKey(key), key).toBe(true)
    }
    for (const key of ['timeout_seconds', 'max_retries', 'debug_mode', 'endpoint_label']) {
      expect(isSecretConfigKey(key), key).toBe(false)
    }
  })
})

describe('updatePluginSettingSchema', () => {
  it('accepts valid scalar config and enable flags', () => {
    const parsed = updatePluginSettingSchema.parse({
      service: 'llm-service',
      kind: 'provider',
      name: 'ollama',
      enabled: false,
      config: { timeout_seconds: 30, label: 'local', strict: true },
    })
    expect(parsed.enabled).toBe(false)
    expect(parsed.config).toEqual({ timeout_seconds: 30, label: 'local', strict: true })
  })

  it('rejects secret-like config keys', () => {
    for (const key of ['api_key', 'clientSecret', 'bearer_token', 'db_password', 'authMode', 'private-key', 'credentials']) {
      const result = updatePluginSettingSchema.safeParse({
        service: 'rag-service',
        kind: 'retriever',
        name: 'pgvector',
        config: { [key]: 'super-secret' },
      })
      expect(result.success, key).toBe(false)
    }
  })

  it('rejects non-finite numbers, long strings, too many keys, and unknown fields', () => {
    expect(
      updatePluginSettingSchema.safeParse({
        service: 'llm-service',
        kind: 'provider',
        name: 'ollama',
        config: { n: Number.POSITIVE_INFINITY },
      }).success,
    ).toBe(false)

    expect(
      updatePluginSettingSchema.safeParse({
        service: 'llm-service',
        kind: 'provider',
        name: 'ollama',
        config: { text: 'a'.repeat(501) },
      }).success,
    ).toBe(false)

    const tooMany = Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`key_${i}`, i]))
    expect(
      updatePluginSettingSchema.safeParse({
        service: 'llm-service',
        kind: 'provider',
        name: 'ollama',
        config: tooMany,
      }).success,
    ).toBe(false)

    expect(
      updatePluginSettingSchema.safeParse({
        service: 'llm-service',
        kind: 'provider',
        name: 'ollama',
        enabled: true,
        locked: false,
      }).success,
    ).toBe(false)
  })

  it('requires enabled, config, or reset: true', () => {
    expect(
      updatePluginSettingSchema.safeParse({
        service: 'core-api',
        kind: 'indexer',
        name: 'pdf',
      }).success,
    ).toBe(false)

    expect(
      updatePluginSettingSchema.safeParse({
        service: 'core-api',
        kind: 'indexer',
        name: 'pdf',
        reset: true,
      }).success,
    ).toBe(true)
  })
})

describe('listPluginSettings & mergePluginSettings', () => {
  it('safely skips invalid configJson and strips unexpected secret keys', async () => {
    state.rows = [
      {
        id: 'llm-service:provider:ollama',
        service: 'llm-service',
        kind: 'provider',
        name: 'ollama',
        enabled: false,
        configJson: '{not-valid-json',
        updatedAt: new Date('2026-12-25T10:00:00.000Z'),
      },
      {
        id: 'rag-service:retriever:qdrant',
        service: 'rag-service',
        kind: 'retriever',
        name: 'qdrant',
        enabled: true,
        configJson: JSON.stringify({ top_k: 5, api_key: 'leaked', timeout: 10 }),
        updatedAt: new Date('2026-12-25T11:00:00.000Z'),
      },
    ]

    const settings = await listPluginSettings()
    expect(settings.get('llm-service:provider:ollama')?.config).toBeNull()
    expect(settings.get('rag-service:retriever:qdrant')?.config).toEqual({
      top_k: 5,
      timeout: 10,
    })
  })

  it('merges overrides and keeps locked auth plugins enabled even with a stale disabled row', async () => {
    state.rows = [
      {
        id: 'llm-service:provider:ollama',
        service: 'llm-service',
        kind: 'provider',
        name: 'ollama',
        enabled: false,
        configJson: JSON.stringify({ timeout_seconds: 45 }),
        updatedAt: new Date('2026-12-25T12:00:00.000Z'),
      },
      {
        id: 'core-api:auth:jwt',
        service: 'core-api',
        kind: 'auth',
        name: 'jwt',
        enabled: false,
        configJson: null,
        updatedAt: new Date('2026-12-25T12:05:00.000Z'),
      },
    ]

    const merged = await mergePluginSettings([
      makePlugin(),
      makePlugin({ service: 'core-api', kind: 'auth', name: 'jwt', enabled: true }),
      makePlugin({ service: 'rag-service', kind: 'reranker', name: 'bm25', enabled: false }),
    ])

    expect(merged[0]).toMatchObject({
      enabled: false,
      defaultEnabled: true,
      locked: false,
      lockReason: null,
      overridden: true,
      config: { timeout_seconds: 45 },
      updatedAt: '2026-12-25T12:00:00.000Z',
    })
    expect(merged[1]).toMatchObject({
      enabled: true,
      defaultEnabled: true,
      locked: true,
      overridden: true,
      config: null,
    })
    expect(merged[1]?.lockReason).toMatch(/Authentication plugin/i)
    expect(merged[2]).toMatchObject({
      enabled: false,
      defaultEnabled: false,
      locked: false,
      lockReason: null,
      overridden: false,
      config: null,
      updatedAt: null,
    })
  })
})

describe('updatePluginSetting', () => {
  it('refuses disabling an auth plugin with conflict', async () => {
    await expect(
      updatePluginSetting(ADMIN, {
        service: 'core-api',
        kind: 'auth',
        name: 'jwt',
        enabled: false,
      }),
    ).rejects.toMatchObject({ code: 'conflict' })

    expect(state.rows).toHaveLength(0)
    expect(state.audit).toHaveLength(0)
  })

  it('upserts config and records plugin.updated audit with key names only', async () => {
    const saved = await updatePluginSetting(ADMIN, {
      service: 'llm-service',
      kind: 'provider',
      name: 'ollama',
      enabled: false,
      config: { timeout_seconds: 30, label: 'internal-value' },
    })

    expect(saved).toMatchObject({
      id: 'llm-service:provider:ollama',
      enabled: false,
      config: { timeout_seconds: 30, label: 'internal-value' },
    })
    expect(state.audit).toHaveLength(1)
    const auditData = state.audit[0]!.data
    expect(auditData.action).toBe('plugin.updated')
    expect(auditData.target).toBe('plugin:llm-service:provider:ollama')
    const detail = JSON.parse(String(auditData.detail))
    expect(detail).toEqual({
      service: 'llm-service',
      kind: 'provider',
      name: 'ollama',
      enabled: false,
      configKeys: ['label', 'timeout_seconds'],
    })
    expect(String(auditData.detail)).not.toContain('internal-value')
  })

  it('preserves existing config when toggling enabled and vice versa', async () => {
    await updatePluginSetting(ADMIN, {
      service: 'llm-service',
      kind: 'provider',
      name: 'ollama',
      enabled: true,
      config: { timeout_seconds: 20 },
    })

    const toggled = await updatePluginSetting(ADMIN, {
      service: 'llm-service',
      kind: 'provider',
      name: 'ollama',
      enabled: false,
    })
    expect(toggled?.enabled).toBe(false)
    expect(toggled?.config).toEqual({ timeout_seconds: 20 })

    const reconfigured = await updatePluginSetting(ADMIN, {
      service: 'llm-service',
      kind: 'provider',
      name: 'ollama',
      config: { timeout_seconds: 60 },
    })
    expect(reconfigured?.enabled).toBe(false)
    expect(reconfigured?.config).toEqual({ timeout_seconds: 60 })
  })

  it('allows updating non-secret config on an auth plugin while forcing enabled: true', async () => {
    state.rows = [
      {
        id: 'core-api:auth:jwt',
        service: 'core-api',
        kind: 'auth',
        name: 'jwt',
        enabled: false,
        configJson: null,
        updatedAt: new Date('2026-12-25T10:00:00.000Z'),
      },
    ]

    const saved = await updatePluginSetting(ADMIN, {
      service: 'core-api',
      kind: 'auth',
      name: 'jwt',
      config: { clock_skew_seconds: 30 },
    })

    expect(saved?.enabled).toBe(true)
    expect(saved?.config).toEqual({ clock_skew_seconds: 30 })
  })

  it('rejects secret keys even when called directly without Zod', async () => {
    await expect(
      updatePluginSetting(ADMIN, {
        service: 'llm-service',
        kind: 'provider',
        name: 'ollama',
        config: { api_key: 'sk-123' },
      }),
    ).rejects.toMatchObject({ code: 'invalid_request' })

    expect(state.rows).toHaveLength(0)
    expect(state.audit).toHaveLength(0)
  })

  it('rolls back database changes when audit write fails', async () => {
    state.failAudit = true
    await expect(
      updatePluginSetting(ADMIN, {
        service: 'llm-service',
        kind: 'provider',
        name: 'ollama',
        enabled: false,
      }),
    ).rejects.toThrow('audit unavailable')

    expect(state.rows).toHaveLength(0)
    expect(state.audit).toHaveLength(0)
  })

  it('resets an override and records plugin.reset audit event', async () => {
    state.rows = [
      {
        id: 'llm-service:provider:ollama',
        service: 'llm-service',
        kind: 'provider',
        name: 'ollama',
        enabled: false,
        configJson: JSON.stringify({ timeout_seconds: 15 }),
        updatedAt: new Date('2026-12-25T10:00:00.000Z'),
      },
    ]

    const result = await updatePluginSetting(ADMIN, {
      service: 'llm-service',
      kind: 'provider',
      name: 'ollama',
      reset: true,
    })

    expect(result).toBeNull()
    expect(state.rows).toHaveLength(0)
    expect(state.audit).toHaveLength(1)
    expect(state.audit[0]!.data.action).toBe('plugin.reset')
    expect(state.audit[0]!.data.target).toBe('plugin:llm-service:provider:ollama')
    expect(JSON.parse(String(state.audit[0]!.data.detail))).toEqual({
      service: 'llm-service',
      kind: 'provider',
      name: 'ollama',
      removed: true,
    })
  })
})
