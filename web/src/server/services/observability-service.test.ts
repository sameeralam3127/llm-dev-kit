// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs')
  const { tmpdir } = require('node:os') as typeof import('node:os')
  const { join } = require('node:path') as typeof import('node:path')
  process.env.DATABASE_URL = `file:${join(mkdtempSync(join(tmpdir(), 'ldk-obs-')), 'test.db')}`
})

vi.mock('@/lib/env', () => ({ getEnv: () => ({ OBS_SLOW_MS: 20_000, CORE_API_URL: 'http://core.test' }) }))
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

import { db } from '@/lib/db'
import { disposeSqlite, pushSchema } from '@/test/sqlite'

import { getRequest, getUsage, listRequests } from './observability-service'

const HOUR = 3_600_000
const now = Date.now()
const SOURCES = JSON.stringify([{ index: 1, title: 'Policy.pdf', page: 1, snippet: 'Allowed.' }])

let alice = ''
let bob = ''
let position = 0
const admin = { id: 'admin-1', email: 'admin@example.test' }

interface Seed {
  user: string
  model?: string
  hoursAgo?: number
  content?: string
  sources?: string | null
  error?: string | null
  truncated?: boolean
  promptTokens?: number | null
  completionTokens?: number | null
  latencyMs?: number | null
  firstTokenMs?: number | null
  rating?: 'up' | 'down'
  question?: string
}

async function seed(s: Seed): Promise<string> {
  const chat = await db.chat.create({ data: { userId: s.user, model: s.model ?? 'llama3.1' } })
  const at = new Date(now - (s.hoursAgo ?? 1) * HOUR)
  await db.message.create({
    data: { chatId: chat.id, role: 'user', content: s.question ?? 'What is the policy?', position: position++, createdAt: at },
  })
  const answer = await db.message.create({
    data: {
      chatId: chat.id,
      role: 'assistant',
      content: s.content ?? 'It is allowed [1].',
      position: position++,
      model: s.model ?? 'llama3.1',
      sources: s.sources === undefined ? SOURCES : s.sources,
      error: s.error ?? null,
      truncated: s.truncated ?? false,
      promptTokens: s.promptTokens === undefined ? 100 : s.promptTokens,
      completionTokens: s.completionTokens === undefined ? 20 : s.completionTokens,
      latencyMs: s.latencyMs === undefined ? 1000 : s.latencyMs,
      firstTokenMs: s.firstTokenMs === undefined ? 200 : s.firstTokenMs,
      createdAt: new Date(at.getTime() + 1000),
    },
  })
  if (s.rating) await db.messageFeedback.create({ data: { messageId: answer.id, userId: s.user, rating: s.rating } })
  return answer.id
}

const ids = { good: '', slow: '', error: '', cut: '', down: '', uncited: '', nosources: '', old: '' }

beforeAll(async () => {
  pushSchema()
  alice = (await db.user.create({ data: { email: 'alice@example.test', name: 'Alice' } })).id
  bob = (await db.user.create({ data: { email: 'bob@example.test', name: 'Bob' } })).id
  ids.good = await seed({ user: alice, latencyMs: 1000, rating: 'up', question: 'Remote work?' })
  ids.slow = await seed({ user: alice, latencyMs: 25_000, firstTokenMs: 900 })
  ids.error = await seed({ user: bob, model: 'qwen2.5', error: 'upstream_error', content: '', sources: null, promptTokens: null, completionTokens: null, latencyMs: 3000, firstTokenMs: null })
  ids.cut = await seed({ user: bob, model: 'qwen2.5', truncated: true, latencyMs: 2000 })
  ids.down = await seed({ user: bob, model: 'qwen2.5', rating: 'down', latencyMs: 4000 })
  ids.uncited = await seed({ user: alice, content: 'It is allowed.', latencyMs: 1500 })
  ids.nosources = await seed({ user: alice, sources: null, content: 'I do not know.', latencyMs: null, promptTokens: null, completionTokens: 5 })
  ids.old = await seed({ user: alice, hoursAgo: 24 * 10, latencyMs: 99_000 })
}, 60_000)

afterAll(async () => {
  await db.$disconnect()
  disposeSqlite()
})

describe('getUsage', () => {
  it('aggregates answers inside the range', async () => {
    const usage = await getUsage('7d')
    expect(usage.answers).toBe(7)
    expect(usage.capped).toBe(false)
    expect(usage.tokens).toEqual({ prompt: 500, completion: 105, reported: 6 })
    // Latencies present: 1000, 25000, 3000, 2000, 4000, 1500 (one null skipped).
    expect(usage.latency).toEqual({ p50: 2000, p95: 25_000 })
    expect(usage.firstToken.p95).toBe(900)
    expect(usage.errorRate).toBeCloseTo(1 / 7)
    expect(usage.feedback).toEqual({ up: 1, down: 1 })
  })

  it('breaks down by model, user and day', async () => {
    const usage = await getUsage('7d')
    const qwen = usage.models.find((m) => m.model === 'qwen2.5')
    expect(qwen).toEqual({ model: 'qwen2.5', answers: 3, tokens: 240, p95LatencyMs: 4000, errorRate: 1 / 3, down: 1 })
    expect(usage.users.map((u) => u.email)).toEqual(['alice@example.test', 'bob@example.test'])
    expect(usage.users[0]).toMatchObject({ name: 'Alice', answers: 4, tokens: 365 })
    // UTC dates from the range start to today, inclusive.
    expect(usage.days).toHaveLength(8)
    expect(usage.days.reduce((sum, d) => sum + d.answers, 0)).toBe(7)
  })

  it('reports nothing for an empty range rather than zeros', async () => {
    const future = await getUsage('24h', new Date(now + 365 * 24 * HOUR))
    expect(future).toMatchObject({ answers: 0, errorRate: null, latency: { p50: null, p95: null }, models: [], users: [] })
    expect(future.days).toHaveLength(2)
    expect(future.days.every((d) => d.answers === 0 && d.p95LatencyMs === null)).toBe(true)
  })
})

describe('listRequests', () => {
  it('lists newest first, with metadata but no text', async () => {
    const page = await listRequests({ range: '7d' })
    expect(page.rows).toHaveLength(7)
    expect(page.nextCursor).toBeNull()
    const times = page.rows.map((r) => r.createdAt)
    expect([...times].sort().reverse()).toEqual(times)
    for (const row of page.rows) {
      expect(row).not.toHaveProperty('content')
      expect(row).not.toHaveProperty('answer')
      expect(row).not.toHaveProperty('question')
    }
    const good = page.rows.find((r) => r.id === ids.good)
    expect(good).toMatchObject({ user: { email: 'alice@example.test' }, promptTokens: 100, rating: 'up', flags: [] })
  })

  it('filters by flag and rating', async () => {
    expect((await listRequests({ range: '7d', flag: 'error' })).rows.map((r) => r.id)).toEqual([ids.error])
    expect((await listRequests({ range: '7d', flag: 'slow' })).rows.map((r) => r.id)).toEqual([ids.slow])
    expect((await listRequests({ range: '7d', flag: 'no_citations' })).rows.map((r) => r.id)).toEqual([ids.uncited])
    expect((await listRequests({ range: '7d', flag: 'no_sources' })).rows.map((r) => r.id)).toEqual([ids.nosources])
    expect((await listRequests({ range: '7d', rating: 'down' })).rows.map((r) => r.id)).toEqual([ids.down])
    expect((await listRequests({ range: '7d', model: 'qwen2.5' })).rows).toHaveLength(3)
    expect((await listRequests({ range: '7d', userId: bob })).rows).toHaveLength(3)
  })

  it('lists answers to review: rated down or flagged', async () => {
    const review = (await listRequests({ range: '7d', review: true })).rows.map((r) => r.id).sort()
    expect(review).toEqual([ids.slow, ids.error, ids.cut, ids.down, ids.uncited, ids.nosources].sort())
  })

  it('pages through many answers without overlap', async () => {
    const carol = (await db.user.create({ data: { email: 'carol@example.test' } })).id
    for (let i = 0; i < 60; i++) await seed({ user: carol, hoursAgo: 2 + i / 100 })
    const first = await listRequests({ range: '7d', userId: carol })
    expect(first.rows).toHaveLength(50)
    expect(first.nextCursor).not.toBeNull()
    const second = await listRequests({ range: '7d', userId: carol, ...(first.nextCursor ? { cursor: first.nextCursor } : {}) })
    expect(second.rows).toHaveLength(10)
    expect(second.nextCursor).toBeNull()
    const all = new Set([...first.rows, ...second.rows].map((r) => r.id))
    expect(all.size).toBe(60)
    await db.user.delete({ where: { id: carol } })
  })
})

describe('getRequest', () => {
  it('returns the question and answer, and audits the view', async () => {
    const detail = await getRequest(admin, ids.good)
    expect(detail).toMatchObject({ id: ids.good, question: 'Remote work?', answer: 'It is allowed [1].', rating: 'up' })
    expect(detail.sources).toHaveLength(1)
    const events = await db.auditEvent.findMany({ where: { action: 'observability.message_viewed' } })
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ actorId: 'admin-1', target: `message:${ids.good}`, detail: null })
  })

  it('refuses unknown ids and questions, without auditing', async () => {
    const before = await db.auditEvent.count()
    await expect(getRequest(admin, 'nope')).rejects.toMatchObject({ code: 'not_found' })
    const question = await db.message.findFirstOrThrow({ where: { role: 'user' } })
    await expect(getRequest(admin, question.id)).rejects.toMatchObject({ code: 'not_found' })
    expect(await db.auditEvent.count()).toBe(before)
  })
})
