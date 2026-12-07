import { describe, expect, it } from 'vitest'

import { toMessageDTO } from './mappers'

const row = {
  id: 'm1', chatId: 'c1', role: 'assistant', content: 'A', position: 1, model: 'llama3.1', error: null,
  truncated: false, sources: null, editedAt: null, createdAt: new Date(0), updatedAt: new Date(0),
  promptTokens: null, completionTokens: null, latencyMs: null, firstTokenMs: null,
}

describe('toMessageDTO feedback', () => {
  it('is null without a rating', () => {
    expect(toMessageDTO({ ...row, feedback: [] }).feedback).toBeNull()
    expect(toMessageDTO(row).feedback).toBeNull()
  })

  it('carries the rating and comment', () => {
    expect(toMessageDTO({ ...row, feedback: [{ rating: 'down', comment: 'Wrong' }] }).feedback).toEqual({
      rating: 'down',
      comment: 'Wrong',
    })
  })
})
