// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs')
  const { tmpdir } = require('node:os') as typeof import('node:os')
  const { join } = require('node:path') as typeof import('node:path')
  process.env.DATABASE_URL = `file:${join(mkdtempSync(join(tmpdir(), 'ldk-chat-title-')), 'test.db')}`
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

import { createChat, getSharedChat, prepareTurn, updateChat } from './chat-service'

let userId = ''

beforeAll(async () => {
  pushSchema()
  userId = (await db.user.create({ data: { email: 'titles@example.test' } })).id
}, 60_000)

afterAll(async () => {
  await db.$disconnect()
  disposeSqlite()
})

describe('chat auto-titling on edit', () => {
  it('re-derives an auto-generated title when the first question is edited and updates the share page', async () => {
    const chat = await createChat(userId, {})
    const first = await prepareTurn(userId, {
      chatId: chat.id,
      intent: 'send',
      content: 'Original secret question about account 1234',
    })
    expect(first.title).toBe('Original secret question about account 1234')

    const shared = await updateChat(userId, chat.id, { shared: true })
    expect(shared.shareId).toBeTruthy()
    expect((await getSharedChat(shared.shareId!))?.title).toBe(
      'Original secret question about account 1234',
    )

    const edited = await prepareTurn(userId, {
      chatId: chat.id,
      intent: 'edit',
      targetMessageId: first.userMessage.id,
      content: 'What is the deployment status?',
    })
    expect(edited.title).toBe('What is the deployment status?')

    const sharedAfterEdit = await getSharedChat(shared.shareId!)
    expect(sharedAfterEdit?.title).toBe('What is the deployment status?')
    expect(JSON.stringify(sharedAfterEdit)).not.toContain('Original secret question')

    const editedAgain = await prepareTurn(userId, {
      chatId: chat.id,
      intent: 'edit',
      targetMessageId: first.userMessage.id,
      content: 'How do I configure SSO?',
    })
    expect(editedAgain.title).toBe('How do I configure SSO?')
  })

  it('keeps the auto-generated title when a later user message is sent or edited', async () => {
    const chat = await createChat(userId, {})
    await prepareTurn(userId, {
      chatId: chat.id,
      intent: 'send',
      content: 'First question',
    })
    const second = await prepareTurn(userId, {
      chatId: chat.id,
      intent: 'send',
      content: 'Second question',
    })
    expect(second.title).toBe('First question')

    const editedSecond = await prepareTurn(userId, {
      chatId: chat.id,
      intent: 'edit',
      targetMessageId: second.userMessage.id,
      content: 'Updated second question',
    })
    expect(editedSecond.title).toBe('First question')
  })

  it('does not overwrite a title the user renamed, even if renamed to New chat', async () => {
    const chat = await createChat(userId, {})
    const first = await prepareTurn(userId, {
      chatId: chat.id,
      intent: 'send',
      content: 'First question',
    })

    await updateChat(userId, chat.id, { title: 'My custom title' })
    const edited = await prepareTurn(userId, {
      chatId: chat.id,
      intent: 'edit',
      targetMessageId: first.userMessage.id,
      content: 'Edited first question',
    })
    expect(edited.title).toBe('My custom title')

    await updateChat(userId, chat.id, { title: 'New chat' })
    const editedAgain = await prepareTurn(userId, {
      chatId: chat.id,
      intent: 'edit',
      targetMessageId: first.userMessage.id,
      content: 'Another edit',
    })
    expect(editedAgain.title).toBe('New chat')
  })

  it('does not overwrite a title passed explicitly when creating the chat', async () => {
    const chat = await createChat(userId, { title: 'Chosen at creation' })
    const first = await prepareTurn(userId, {
      chatId: chat.id,
      intent: 'send',
      content: 'Initial question',
    })
    expect(first.title).toBe('Chosen at creation')

    const edited = await prepareTurn(userId, {
      chatId: chat.id,
      intent: 'edit',
      targetMessageId: first.userMessage.id,
      content: 'Edited question',
    })
    expect(edited.title).toBe('Chosen at creation')
  })

  it('re-derives the title when a system message precedes the first user message', async () => {
    const chat = await createChat(userId, {})
    await db.message.create({
      data: { chatId: chat.id, role: 'system', content: 'Be brief.', position: 0 },
    })
    const first = await prepareTurn(userId, {
      chatId: chat.id,
      intent: 'send',
      content: 'First user message',
    })
    expect(first.title).toBe('First user message')

    const edited = await prepareTurn(userId, {
      chatId: chat.id,
      intent: 'edit',
      targetMessageId: first.userMessage.id,
      content: 'Updated user message',
    })
    expect(edited.title).toBe('Updated user message')
  })

  it('keeps autoTitle enabled when non-title fields are updated', async () => {
    const chat = await createChat(userId, {})
    const first = await prepareTurn(userId, {
      chatId: chat.id,
      intent: 'send',
      content: 'Original question',
    })
    await updateChat(userId, chat.id, { pinned: true })

    const edited = await prepareTurn(userId, {
      chatId: chat.id,
      intent: 'edit',
      targetMessageId: first.userMessage.id,
      content: 'Revised question',
    })
    expect(edited.title).toBe('Revised question')
  })

  it('does not re-derive the title when regenerating an answer', async () => {
    const chat = await createChat(userId, {})
    const first = await prepareTurn(userId, {
      chatId: chat.id,
      intent: 'send',
      content: 'Original question',
    })
    await db.message.update({
      where: { id: first.assistantMessageId },
      data: { content: 'Answer' },
    })

    const regenerated = await prepareTurn(userId, {
      chatId: chat.id,
      intent: 'regenerate',
      targetMessageId: first.assistantMessageId,
    })
    expect(regenerated.title).toBe('Original question')
  })
})
