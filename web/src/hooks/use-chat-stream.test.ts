import { describe, expect, it } from 'vitest'

import type { ChatDetail, ChatMessage } from '@/types/chat'

import { applyCompletedTurn, clearedAnswer } from './use-chat-stream'

describe('clearedAnswer', () => {
  it('empties an answer being regenerated, rating included', () => {
    const rated = {
      id: 'a1', chatId: 'c1', role: 'assistant', content: 'Old', position: 1, model: 'm', error: 'x',
      truncated: true, sources: [], editedAt: null, createdAt: '', versions: [],
      feedback: { rating: 'down', comment: 'Wrong' },
    } satisfies ChatMessage
    expect(clearedAnswer(rated)).toMatchObject({ content: '', error: null, truncated: false, feedback: null })
  })
})

describe('applyCompletedTurn', () => {
  it('patches messages, count and updatedAt without losing chat metadata', () => {
    const existing: ChatDetail = {
      id: 'c1',
      title: 'Existing chat',
      model: 'llama3.1',
      pinned: true,
      archived: false,
      folderId: 'f1',
      shareId: null,
      updatedAt: '2026-01-01T00:00:00.000Z',
      createdAt: '2026-01-01T00:00:00.000Z',
      messageCount: 0,
      systemPrompt: 'Be concise',
      messages: [],
    }
    const messages: ChatMessage[] = [
      {
        id: 'u1', chatId: 'c1', role: 'user', content: 'Hi', position: 0, model: null,
        error: null, truncated: false, sources: [], editedAt: null,
        createdAt: '2026-01-01T00:00:01.000Z', versions: [], feedback: null,
      },
      {
        id: 'a1', chatId: 'c1', role: 'assistant', content: 'Hello!', position: 1, model: 'llama3.1',
        error: null, truncated: false, sources: [], editedAt: null,
        createdAt: '2026-01-01T00:00:02.000Z', versions: [], feedback: null,
      },
    ]

    const patched = applyCompletedTurn(existing, messages, '2026-01-02T00:00:00.000Z')
    expect(patched).toEqual({
      ...existing,
      updatedAt: '2026-01-02T00:00:00.000Z',
      messageCount: 2,
      messages,
    })
  })

  it('updates the title when the stream meta event supplies one', () => {
    const existing: ChatDetail = {
      id: 'c1',
      title: 'Original question',
      model: 'llama3.1',
      pinned: false,
      archived: false,
      folderId: null,
      shareId: null,
      updatedAt: '2026-01-01T00:00:00.000Z',
      createdAt: '2026-01-01T00:00:00.000Z',
      messageCount: 2,
      systemPrompt: null,
      messages: [],
    }
    const patched = applyCompletedTurn(existing, [], '2026-01-02T00:00:00.000Z', 'Edited question')
    expect(patched?.title).toBe('Edited question')
  })

  it('returns undefined when no cached chat exists', () => {
    expect(applyCompletedTurn(undefined, [], '2026-01-02T00:00:00.000Z')).toBeUndefined()
  })
})
