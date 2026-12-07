// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { rmSync } from 'node:fs'

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

// A real SQLite file: retention is about which rows a query matches and what
// cascades with them, which a mocked client cannot show.
const dir = vi.hoisted(() => {
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs')
  const { tmpdir } = require('node:os') as typeof import('node:os')
  const { join } = require('node:path') as typeof import('node:path')
  const created = mkdtempSync(join(tmpdir(), 'ldk-retention-'))
  process.env.DATABASE_URL = `file:${join(created, 'test.db')}`
  return created
})

// Each test sets the retention days it needs; 0 is off.
const env = vi.hoisted(() => ({
  DEFAULT_MODEL: 'llama3.1',
  RETENTION_CHAT_DAYS: 0,
  SHARE_LINK_TTL_DAYS: 0,
  API_KEY_MAX_AGE_DAYS: 0,
}))
vi.mock('@/lib/env', () => ({ getEnv: () => env }))
vi.mock('@/server/http', () => {
  class ApiError extends Error {
    constructor(
      readonly code: string,
      message: string,
    ) {
      super(message)
    }
  }
  return {
    ApiError,
    badRequest: (message: string) => new ApiError('bad_request', message),
    notFound: (what: string) => new ApiError('not_found', `${what} not found`),
  }
})

import { db } from '@/lib/db'
import { createApiKey, listApiKeys, resolveApiKey } from '@/server/identity/api-keys'
import { retentionPolicy } from '@/server/retention'

import { getSharedChat } from './chat-service'
import { applyRetention, retentionEnabled } from './retention-service'

const DAY = 24 * 60 * 60 * 1000
const now = new Date()
const daysAgo = (days: number) => new Date(now.getTime() - days * DAY)

let userId = ''

beforeAll(async () => {
  execFileSync('npx', ['prisma', 'db', 'push', '--skip-generate'], {
    env: { ...process.env },
    stdio: 'ignore',
  })
  userId = (await db.user.create({ data: { email: 'retention@example.test' } })).id
}, 60_000)

afterAll(async () => {
  await db.$disconnect()
  rmSync(dir, { recursive: true, force: true })
})

beforeEach(async () => {
  env.RETENTION_CHAT_DAYS = 0
  env.SHARE_LINK_TTL_DAYS = 0
  env.API_KEY_MAX_AGE_DAYS = 0
  await db.chat.deleteMany()
  await db.apiKey.deleteMany()
})

/** A chat last touched `ageDays` ago, with one message and one older version. */
async function chatTouched(ageDays: number, share?: { id: string; ageDays: number | null }) {
  const at = daysAgo(ageDays)
  const chat = await db.chat.create({
    data: {
      userId,
      model: 'llama3.1',
      ...(share
        ? { shareId: share.id, sharedAt: share.ageDays === null ? null : daysAgo(share.ageDays) }
        : {}),
      messages: {
        create: {
          role: 'user',
          content: 'a question',
          position: 0,
          versions: { create: { content: 'an earlier question', position: 0 } },
        },
      },
    },
  })
  // @updatedAt is set on every write, so backdate it explicitly.
  await db.chat.update({ where: { id: chat.id }, data: { updatedAt: at } })
  return chat.id
}

describe('with every setting off', () => {
  it('touches nothing', async () => {
    const old = await chatTouched(4000, { id: 'share-old', ageDays: 4000 })
    expect(retentionEnabled(retentionPolicy())).toBe(false)

    expect(await applyRetention(retentionPolicy(), now)).toEqual({
      chatsDeleted: 0,
      shareLinksUnpublished: 0,
    })
    expect(await db.chat.findUnique({ where: { id: old } })).not.toBeNull()
    expect(await getSharedChat('share-old')).not.toBeNull()
  })
})

describe('RETENTION_CHAT_DAYS', () => {
  it('deletes chats untouched for longer, with their messages and versions', async () => {
    env.RETENTION_CHAT_DAYS = 30
    const stale = await chatTouched(31)
    const fresh = await chatTouched(29)

    const result = await applyRetention(retentionPolicy(), now)

    expect(result.chatsDeleted).toBe(1)
    expect(await db.chat.findUnique({ where: { id: stale } })).toBeNull()
    expect(await db.message.count({ where: { chatId: stale } })).toBe(0)
    expect(await db.chat.findUnique({ where: { id: fresh } })).not.toBeNull()
    expect(await db.message.count({ where: { chatId: fresh } })).toBe(1)
    // Versions belong only to messages that still exist.
    expect(await db.messageVersion.count()).toBe(1)
  })

  it('is safe to run twice, as several replicas would', async () => {
    env.RETENTION_CHAT_DAYS = 30
    await chatTouched(31)
    const [a, b] = await Promise.all([
      applyRetention(retentionPolicy(), now),
      applyRetention(retentionPolicy(), now),
    ])
    expect(a.chatsDeleted + b.chatsDeleted).toBe(1)
    expect(await db.chat.count()).toBe(0)
  })
})

describe('SHARE_LINK_TTL_DAYS', () => {
  it('stops resolving an expired link at read time, before any cleanup', async () => {
    env.SHARE_LINK_TTL_DAYS = 7
    await chatTouched(1, { id: 'share-expired', ageDays: 8 })
    await chatTouched(1, { id: 'share-current', ageDays: 6 })
    await chatTouched(1, { id: 'share-undated', ageDays: null })

    expect(await getSharedChat('share-expired')).toBeNull()
    expect(await getSharedChat('share-undated')).toBeNull()
    expect((await getSharedChat('share-current'))?.messages).toHaveLength(1)
  })

  it('cleanup unpublishes expired links and keeps the chat and its age', async () => {
    env.SHARE_LINK_TTL_DAYS = 7
    const expired = await chatTouched(20, { id: 'share-expired', ageDays: 8 })
    const current = await chatTouched(1, { id: 'share-current', ageDays: 6 })
    const before = (await db.chat.findUniqueOrThrow({ where: { id: expired } })).updatedAt

    const result = await applyRetention(retentionPolicy(), now)

    expect(result.shareLinksUnpublished).toBe(1)
    const unpublished = await db.chat.findUniqueOrThrow({ where: { id: expired } })
    expect(unpublished.shareId).toBeNull()
    expect(unpublished.sharedAt).toBeNull()
    // Unpublishing is not activity: the chat's own retention clock is unchanged.
    expect(unpublished.updatedAt).toEqual(before)
    expect((await db.chat.findUniqueOrThrow({ where: { id: current } })).shareId).toBe(
      'share-current',
    )
  })
})

describe('API_KEY_MAX_AGE_DAYS', () => {
  async function keyCreated(ageDays: number) {
    const created = await createApiKey(userId, `key ${ageDays}`)
    await db.apiKey.update({ where: { id: created.id }, data: { createdAt: daysAgo(ageDays) } })
    return created.key
  }

  it('refuses a key older than the limit at exchange, and accepts a younger one', async () => {
    const old = await keyCreated(91)
    const young = await keyCreated(89)
    // Off: age does not matter.
    expect(await resolveApiKey(old)).toBe(userId)

    env.API_KEY_MAX_AGE_DAYS = 90
    expect(await resolveApiKey(old)).toBeNull()
    expect(await resolveApiKey(young)).toBe(userId)
  })

  it('never deletes keys, and tells the owner when each expires', async () => {
    await keyCreated(91)
    env.API_KEY_MAX_AGE_DAYS = 90
    await applyRetention(retentionPolicy(), now)

    const keys = await listApiKeys(userId)
    expect(keys).toHaveLength(1)
    const expires = new Date(keys[0]!.expiresAt!)
    expect(expires.getTime()).toBeLessThan(now.getTime())

    env.API_KEY_MAX_AGE_DAYS = 0
    expect((await listApiKeys(userId))[0]!.expiresAt).toBeNull()
  })
})
