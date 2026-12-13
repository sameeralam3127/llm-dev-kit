// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ session: { user: { id: 'user-1' } } as { user: { id: string } } | null }))
const service = vi.hoisted(() => ({
  setFeedback: vi.fn(async () => ({ rating: 'down', comment: 'Wrong' })),
  clearFeedback: vi.fn(async () => undefined),
}))

vi.mock('@/lib/auth', () => ({ auth: async () => state.session }))
vi.mock('@/lib/db', () => ({ db: {} }))
vi.mock('@/server/services/feedback-service', () => service)

import { DELETE, PUT } from './route'

const context = { params: Promise.resolve({ messageId: 'msg-1' }) }
const put = (body: unknown) =>
  PUT(new Request('http://app.test/api/messages/msg-1/feedback', { method: 'PUT', body: JSON.stringify(body) }), context)

afterEach(() => {
  vi.clearAllMocks()
  state.session = { user: { id: 'user-1' } }
})

describe('PUT /api/messages/:id/feedback', () => {
  it('needs a session', async () => {
    state.session = null
    expect((await put({ rating: 'up' })).status).toBe(401)
    expect(service.setFeedback).not.toHaveBeenCalled()
  })

  it('rejects an unknown rating', async () => {
    expect((await put({ rating: 'meh' })).status).toBe(400)
  })

  it('rejects a comment over 1000 characters', async () => {
    expect((await put({ rating: 'down', comment: 'x'.repeat(1001) })).status).toBe(400)
  })

  it('saves for the signed-in user', async () => {
    const response = await put({ rating: 'down', comment: '  Wrong  ' })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ data: { rating: 'down', comment: 'Wrong' } })
    expect(service.setFeedback).toHaveBeenCalledWith('user-1', 'msg-1', { rating: 'down', comment: 'Wrong' })
  })
})

describe('DELETE /api/messages/:id/feedback', () => {
  it('clears for the signed-in user', async () => {
    const response = await DELETE(new Request('http://app.test/x', { method: 'DELETE' }), context)
    expect(response.status).toBe(204)
    expect(service.clearFeedback).toHaveBeenCalledWith('user-1', 'msg-1')
  })
})
