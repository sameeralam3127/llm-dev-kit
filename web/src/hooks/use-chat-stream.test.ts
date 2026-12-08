import { describe, expect, it } from 'vitest'

import type { ChatMessage } from '@/types/chat'

import { clearedAnswer } from './use-chat-stream'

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
