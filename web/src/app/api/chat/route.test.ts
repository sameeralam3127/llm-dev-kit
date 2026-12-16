// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'

import { OpenAICompatibleProvider } from '@/lib/llm/openai-compatible'

const mocks = vi.hoisted(() => ({
  finalizeAssistantMessage: vi.fn(async () => undefined),
  auditCreate: vi.fn(async () => undefined),
}))

vi.mock('@/lib/auth', () => ({ auth: async () => ({ user: { id: 'user-1', email: 'alice@example.test' } }) }))
vi.mock('@/lib/db', () => ({ db: { auditEvent: { create: mocks.auditCreate } } }))
vi.mock('@/lib/llm', () => ({
  backendOptions: async () => ({}),
  noteModelHost: () => undefined,
  getChatProvider: () => new OpenAICompatibleProvider({ baseUrl: 'http://rag.test/v1', timeoutMs: 5000 }),
}))
vi.mock('@/server/services/chat-service', () => ({
  prepareTurn: async () => ({
    chatId: 'chat-1',
    title: 'Test chat',
    userMessage: { id: 'message-1' },
    assistantMessageId: 'message-2',
    model: 'test-model',
    providerMessages: [{ role: 'user', content: 'Test question' }],
  }),
  finalizeAssistantMessage: mocks.finalizeAssistantMessage,
}))

import { POST } from './route'

function chatRequest() {
  return new Request('http://app.test/api/chat', {
    method: 'POST',
    body: JSON.stringify({ chatId: 'chat-1', intent: 'send', content: 'Test question' }),
  })
}

afterEach(() => {
  delete process.env.DEBUG_LOG_PROMPTS
  vi.clearAllMocks()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('stream failures', () => {
  it('keeps partial output and stores only a failure code', async () => {
    const canary = 'synthetic-backend-error-detail'
    vi.stubGlobal('fetch', async () => new Response(
      `data: ${JSON.stringify({ choices: [{ delta: { content: 'Partial answer' } }] })}\n\n` +
      `data: ${JSON.stringify({ error: { message: canary } })}\n\n`,
    ))

    const body = await (await POST(chatRequest())).text()
    expect(body).not.toContain(canary)
    expect(body).toContain('The upstream service could not complete the request')
    expect(mocks.finalizeAssistantMessage).toHaveBeenCalledWith(expect.objectContaining({
      content: 'Partial answer',
      errorCode: 'upstream_error',
      truncated: true,
    }))
  })

  it('keeps database exception details out of logs and responses', async () => {
    const canary = 'synthetic-database-error-detail'
    mocks.finalizeAssistantMessage.mockRejectedValueOnce(new Error(canary))
    vi.stubGlobal('fetch', async () => new Response('data: [DONE]\n\n'))
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)

    const body = await (await POST(chatRequest())).text()
    expect(body).not.toContain(canary)
    expect(log.mock.calls).toEqual([['[chat] failed to persist assistant message']])
  })

  it('omits prompts from logs unless DEBUG_LOG_PROMPTS=true', async () => {
    vi.stubGlobal('fetch', async () => new Response('data: [DONE]\n\n'))
    const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)

    await (await POST(chatRequest())).text()
    expect(write).not.toHaveBeenCalled()

    process.env.DEBUG_LOG_PROMPTS = 'true'
    await (await POST(chatRequest())).text()
    expect(write).toHaveBeenCalledTimes(1)
    expect(String(write.mock.calls[0]?.[0])).toContain('Test question')
  })

  it('records append-only chat audit event with model, documents, and stayedLocal', async () => {
    vi.stubGlobal(
      'fetch',
      async () =>
        new Response(
          `data: ${JSON.stringify({
            choices: [{ delta: { content: 'Answer' } }],
            citations: [{ title: 'handbook.pdf', page: 1, snippet: 'policy' }],
          })}\n\n` + 'data: [DONE]\n\n',
        ),
    )

    await (await POST(chatRequest())).text()
    expect(mocks.auditCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorId: 'user-1',
        actorEmail: 'alice@example.test',
        action: 'chat.completed',
        target: 'chat:chat-1',
        detail: JSON.stringify({
          model: 'test-model',
          documents: ['handbook.pdf'],
          stayedLocal: true,
        }),
      }),
    })
  })
})
