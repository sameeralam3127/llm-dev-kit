// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs')
  const { tmpdir } = require('node:os') as typeof import('node:os')
  const { join } = require('node:path') as typeof import('node:path')
  process.env.DATABASE_URL = `file:${join(mkdtempSync(join(tmpdir(), 'ldk-metrics-')), 'test.db')}`
})

vi.mock('@/lib/env', () => ({ getEnv: () => ({ DEFAULT_MODEL: 'llama3.1' }) }))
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
import { disposeSqlite, pushSchema } from '@/test/sqlite'

import { finalizeAssistantMessage, prepareTurn } from './chat-service'

let userId = ''

beforeAll(async () => {
  pushSchema()
  userId = (await db.user.create({ data: { email: 'metrics@example.test' } })).id
}, 60_000)

afterAll(async () => {
  await db.$disconnect()
  disposeSqlite()
})

const metricFields = { promptTokens: true, completionTokens: true, latencyMs: true, firstTokenMs: true } as const

async function answeredTurn(metrics?: Parameters<typeof finalizeAssistantMessage>[0]['metrics']) {
  const chatId = (await db.chat.create({ data: { userId, model: 'llama3.1' } })).id
  const turn = await prepareTurn(userId, { chatId, intent: 'send', content: 'What is the policy?' })
  await finalizeAssistantMessage({
    messageId: turn.assistantMessageId,
    chatId,
    content: 'It is allowed [1].',
    model: 'llama3.1',
    truncated: false,
    errorCode: null,
    ...(metrics ? { metrics } : {}),
  })
  return { chatId, turn }
}

describe('answer metrics', () => {
  it('stores metrics on finalize', async () => {
    const { turn } = await answeredTurn({ promptTokens: 10, completionTokens: 5, latencyMs: 1234, firstTokenMs: 200 })
    const row = await db.message.findUniqueOrThrow({ where: { id: turn.assistantMessageId }, select: metricFields })
    expect(row).toEqual({ promptTokens: 10, completionTokens: 5, latencyMs: 1234, firstTokenMs: 200 })
  })

  it('stores null tokens when usage was not reported', async () => {
    const { turn } = await answeredTurn({ promptTokens: null, completionTokens: null, latencyMs: 900, firstTokenMs: null })
    const row = await db.message.findUniqueOrThrow({ where: { id: turn.assistantMessageId }, select: metricFields })
    expect(row).toEqual({ promptTokens: null, completionTokens: null, latencyMs: 900, firstTokenMs: null })
  })

  it('regenerate clears metrics and feedback of the replaced answer', async () => {
    const { chatId, turn } = await answeredTurn({ promptTokens: 10, completionTokens: 5, latencyMs: 1234, firstTokenMs: 200 })
    await db.messageFeedback.create({ data: { messageId: turn.assistantMessageId, userId, rating: 'down' } })

    await prepareTurn(userId, { chatId, intent: 'regenerate', targetMessageId: turn.assistantMessageId })

    const row = await db.message.findUniqueOrThrow({ where: { id: turn.assistantMessageId }, select: metricFields })
    expect(row).toEqual({ promptTokens: null, completionTokens: null, latencyMs: null, firstTokenMs: null })
    expect(await db.messageFeedback.count({ where: { messageId: turn.assistantMessageId } })).toBe(0)
  })

  it('edit removes later answers together with their feedback', async () => {
    const { chatId, turn } = await answeredTurn({ promptTokens: 1, completionTokens: 1, latencyMs: 1, firstTokenMs: 1 })
    await db.messageFeedback.create({ data: { messageId: turn.assistantMessageId, userId, rating: 'up' } })

    await prepareTurn(userId, { chatId, intent: 'edit', targetMessageId: turn.userMessage.id, content: 'Edited question' })

    expect(await db.messageFeedback.count({ where: { messageId: turn.assistantMessageId } })).toBe(0)
  })
})
