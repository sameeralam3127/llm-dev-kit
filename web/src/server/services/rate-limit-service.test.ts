// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

interface StoredRow {
  key: string
  limit: number
  windowSeconds: number
  updatedAt: Date
}

const state = vi.hoisted(() => ({
  rows: new Map<string, StoredRow>(),
  audit: [] as Array<{ data: Record<string, unknown> }>,
  failFindMany: false,
  findManyCalls: 0,
}))

vi.mock('@/lib/db', () => {
  const rateLimitSetting = {
    findMany: async () => {
      state.findManyCalls += 1
      if (state.failFindMany) throw new Error('db unavailable')
      return Array.from(state.rows.values()).map((row) => ({ ...row }))
    },
    findUnique: async ({ where }: { where: { key: string } }) => {
      const row = state.rows.get(where.key)
      return row ? { ...row } : null
    },
    upsert: async ({
      where,
      create,
      update,
    }: {
      where: { key: string }
      create: { key: string; limit: number; windowSeconds: number }
      update: { limit: number; windowSeconds: number }
    }) => {
      const now = new Date('2026-12-25T12:00:00Z')
      const existing = state.rows.get(where.key)
      const next: StoredRow = existing
        ? { ...existing, ...update, updatedAt: now }
        : { ...create, updatedAt: now }
      state.rows.set(where.key, next)
      return { ...next }
    },
    deleteMany: async ({ where }: { where: { key: string } }) => {
      const existed = state.rows.delete(where.key)
      return { count: existed ? 1 : 0 }
    },
  }
  const auditEvent = {
    create: async (args: { data: Record<string, unknown> }) => {
      state.audit.push(args)
    },
  }
  const db = {
    rateLimitSetting,
    auditEvent,
    $transaction: async <T,>(fn: (tx: { rateLimitSetting: typeof rateLimitSetting; auditEvent: typeof auditEvent }) => Promise<T>) => {
      const rowsBefore = new Map(Array.from(state.rows.entries()).map(([k, v]) => [k, { ...v }]))
      const auditBefore = state.audit.length
      try {
        return await fn({ rateLimitSetting, auditEvent })
      } catch (error) {
        state.rows = rowsBefore
        state.audit.length = auditBefore
        throw error
      }
    },
  }
  return { db }
})

import { RATE_LIMIT_LABELS, RATE_LIMITS } from '@/server/rate-limit'
import {
  getEffectiveRateLimit,
  invalidateRateLimitCache,
  listRateLimits,
  resetRateLimit,
  updateRateLimit,
} from '@/server/services/rate-limit-service'

const ADMIN = { id: 'admin-1', email: 'admin@example.test' }

beforeEach(() => {
  state.rows.clear()
  state.audit = []
  state.failFindMany = false
  state.findManyCalls = 0
  invalidateRateLimitCache()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('rate-limit-service', () => {
  it('lists defaults when no overrides exist', async () => {
    const rules = await listRateLimits()
    expect(rules.map((r) => r.key)).toEqual([
      'register',
      'signIn',
      'signInFailures',
      'chat',
      'tokenExchange',
    ])
    for (const rule of rules) {
      expect(rule.name).toBe(RATE_LIMIT_LABELS[rule.key])
      expect(rule.limit).toBe(RATE_LIMITS[rule.key].limit)
      expect(rule.windowSeconds).toBe(RATE_LIMITS[rule.key].windowMs / 1000)
      expect(rule.defaultLimit).toBe(RATE_LIMITS[rule.key].limit)
      expect(rule.defaultWindowSeconds).toBe(RATE_LIMITS[rule.key].windowMs / 1000)
      expect(rule.overridden).toBe(false)
      expect(rule.updatedAt).toBeNull()
    }
  })

  it('merges persisted overrides over defaults in listRateLimits', async () => {
    const updatedAt = new Date('2026-12-25T10:00:00Z')
    state.rows.set('chat', { key: 'chat', limit: 120, windowSeconds: 30, updatedAt })

    const rules = await listRateLimits()
    const chat = rules.find((r) => r.key === 'chat')!
    expect(chat).toEqual({
      key: 'chat',
      name: 'Chat messages',
      limit: 120,
      windowSeconds: 30,
      per: RATE_LIMITS.chat.per,
      defaultLimit: RATE_LIMITS.chat.limit,
      defaultWindowSeconds: RATE_LIMITS.chat.windowMs / 1000,
      overridden: true,
      updatedAt: updatedAt.toISOString(),
    })

    const register = rules.find((r) => r.key === 'register')!
    expect(register.overridden).toBe(false)
  })

  it('caches effective rate limits for 30s and refreshes after TTL or invalidation', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-25T12:00:00Z'))

    state.rows.set('chat', { key: 'chat', limit: 25, windowSeconds: 45, updatedAt: new Date() })
    expect(await getEffectiveRateLimit('chat')).toEqual({
      limit: 25,
      windowMs: 45_000,
      per: RATE_LIMITS.chat.per,
    })
    expect(state.findManyCalls).toBe(1)

    // Mutate DB directly without invalidating: cache should still serve old value.
    state.rows.set('chat', { key: 'chat', limit: 99, windowSeconds: 60, updatedAt: new Date() })
    expect(await getEffectiveRateLimit('chat')).toEqual({
      limit: 25,
      windowMs: 45_000,
      per: RATE_LIMITS.chat.per,
    })
    expect(state.findManyCalls).toBe(1)

    // Advance past 30s TTL: cache should refresh.
    vi.setSystemTime(new Date('2026-12-25T12:00:31Z'))
    expect(await getEffectiveRateLimit('chat')).toEqual({
      limit: 99,
      windowMs: 60_000,
      per: RATE_LIMITS.chat.per,
    })
    expect(state.findManyCalls).toBe(2)

    // Explicit invalidation forces immediate reload.
    state.rows.set('chat', { key: 'chat', limit: 15, windowSeconds: 20, updatedAt: new Date() })
    invalidateRateLimitCache()
    expect(await getEffectiveRateLimit('chat')).toEqual({
      limit: 15,
      windowMs: 20_000,
      per: RATE_LIMITS.chat.per,
    })
    expect(state.findManyCalls).toBe(3)
  })

  it('falls back to built-in defaults if the database query fails', async () => {
    state.failFindMany = true
    expect(await getEffectiveRateLimit('register')).toEqual(RATE_LIMITS.register)
  })

  it('updates a rate limit, invalidates cache, and writes an audit event', async () => {
    // Prime cache with default first.
    expect((await getEffectiveRateLimit('signIn')).limit).toBe(RATE_LIMITS.signIn.limit)

    const updated = await updateRateLimit(ADMIN, {
      key: 'signIn',
      limit: 20,
      windowSeconds: 120,
    })
    expect(updated).toMatchObject({
      key: 'signIn',
      name: 'Password sign-in',
      limit: 20,
      windowSeconds: 120,
      defaultLimit: RATE_LIMITS.signIn.limit,
      defaultWindowSeconds: RATE_LIMITS.signIn.windowMs / 1000,
      overridden: true,
    })
    expect(updated.updatedAt).toBe('2026-12-25T12:00:00.000Z')

    // Cache was invalidated by updateRateLimit.
    expect(await getEffectiveRateLimit('signIn')).toEqual({
      limit: 20,
      windowMs: 120_000,
      per: RATE_LIMITS.signIn.per,
    })

    expect(state.audit).toHaveLength(1)
    expect(state.audit[0]!.data).toMatchObject({
      actorId: 'admin-1',
      actorEmail: 'admin@example.test',
      action: 'rate_limit.updated',
      target: 'rate_limit:signIn',
    })
    expect(JSON.parse(state.audit[0]!.data['detail'] as string)).toEqual({
      name: 'Password sign-in',
      limit: 20,
      windowSeconds: 120,
      previousLimit: RATE_LIMITS.signIn.limit,
      previousWindowSeconds: RATE_LIMITS.signIn.windowMs / 1000,
    })
  })

  it('resets an overridden rate limit, invalidates cache, and writes an audit event', async () => {
    state.rows.set('tokenExchange', {
      key: 'tokenExchange',
      limit: 100,
      windowSeconds: 300,
      updatedAt: new Date('2026-12-25T11:00:00Z'),
    })
    // Prime cache with override first.
    expect((await getEffectiveRateLimit('tokenExchange')).limit).toBe(100)

    const reset = await resetRateLimit(ADMIN, 'tokenExchange')
    expect(reset).toMatchObject({
      key: 'tokenExchange',
      name: 'Invalid API keys',
      limit: RATE_LIMITS.tokenExchange.limit,
      windowSeconds: RATE_LIMITS.tokenExchange.windowMs / 1000,
      overridden: false,
      updatedAt: null,
    })
    expect(state.rows.has('tokenExchange')).toBe(false)

    // Cache was invalidated by resetRateLimit.
    expect(await getEffectiveRateLimit('tokenExchange')).toEqual(RATE_LIMITS.tokenExchange)

    expect(state.audit).toHaveLength(1)
    expect(state.audit[0]!.data).toMatchObject({
      actorId: 'admin-1',
      actorEmail: 'admin@example.test',
      action: 'rate_limit.reset',
      target: 'rate_limit:tokenExchange',
    })
    expect(JSON.parse(state.audit[0]!.data['detail'] as string)).toEqual({
      name: 'Invalid API keys',
      limit: RATE_LIMITS.tokenExchange.limit,
      windowSeconds: RATE_LIMITS.tokenExchange.windowMs / 1000,
      previousLimit: 100,
      previousWindowSeconds: 300,
    })
  })

  it('handles resetting a key that has no override while recording an audit event', async () => {
    const reset = await resetRateLimit(ADMIN, 'chat')
    expect(reset.overridden).toBe(false)
    expect(reset.limit).toBe(RATE_LIMITS.chat.limit)
    expect(state.audit).toHaveLength(1)
    expect(state.audit[0]!.data).toMatchObject({
      action: 'rate_limit.reset',
      target: 'rate_limit:chat',
    })
  })
})
