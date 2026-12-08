// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs')
  const { tmpdir } = require('node:os') as typeof import('node:os')
  const { join } = require('node:path') as typeof import('node:path')
  process.env.DATABASE_URL = `file:${join(mkdtempSync(join(tmpdir(), 'ldk-feedback-')), 'test.db')}`
})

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

import { clearFeedback, setFeedback } from './feedback-service'

let owner = ''
let stranger = ''
let answerId = ''
let questionId = ''

beforeAll(async () => {
  pushSchema()
  owner = (await db.user.create({ data: { email: 'owner@example.test' } })).id
  stranger = (await db.user.create({ data: { email: 'stranger@example.test' } })).id
  const chat = await db.chat.create({ data: { userId: owner, model: 'llama3.1' } })
  questionId = (await db.message.create({ data: { chatId: chat.id, role: 'user', content: 'Q', position: 0 } })).id
  answerId = (await db.message.create({ data: { chatId: chat.id, role: 'assistant', content: 'A', position: 1 } })).id
}, 60_000)

afterAll(async () => {
  await db.$disconnect()
  disposeSqlite()
})

describe('feedback', () => {
  it('keeps one rating per user and message, replacing the previous one', async () => {
    await setFeedback(owner, answerId, { rating: 'up' })
    const saved = await setFeedback(owner, answerId, { rating: 'down', comment: 'Wrong policy' })
    expect(saved).toEqual({ rating: 'down', comment: 'Wrong policy' })
    const rows = await db.messageFeedback.findMany({ where: { messageId: answerId } })
    expect(rows).toHaveLength(1)
    expect(rows[0]?.rating).toBe('down')
  })

  it('stores a blank comment as none', async () => {
    await expect(setFeedback(owner, answerId, { rating: 'down', comment: '' })).resolves.toEqual({
      rating: 'down',
      comment: null,
    })
  })

  it("refuses a message in someone else's chat without writing", async () => {
    await db.messageFeedback.deleteMany({})
    await expect(setFeedback(stranger, answerId, { rating: 'up' })).rejects.toMatchObject({ code: 'not_found' })
    expect(await db.messageFeedback.count()).toBe(0)
  })

  it("refuses the user's own question", async () => {
    await expect(setFeedback(owner, questionId, { rating: 'up' })).rejects.toMatchObject({ code: 'not_found' })
  })

  it('clears a rating, and clearing nothing is fine', async () => {
    await setFeedback(owner, answerId, { rating: 'up' })
    await clearFeedback(owner, answerId)
    await expect(clearFeedback(owner, answerId)).resolves.toBeUndefined()
    expect(await db.messageFeedback.count({ where: { messageId: answerId } })).toBe(0)
  })

  it("refuses to clear on someone else's chat", async () => {
    await expect(clearFeedback(stranger, answerId)).rejects.toMatchObject({ code: 'not_found' })
  })
})
