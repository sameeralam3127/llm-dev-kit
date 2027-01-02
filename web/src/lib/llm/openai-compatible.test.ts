// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'

import { OpenAICompatibleProvider } from './openai-compatible'

const ERROR_CANARY = 'synthetic-provider-diagnostic'

const chunk = (content: string) =>
  `data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: null }] })}\n\n`

function serve(...frames: string[]) {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const frame of frames) controller.enqueue(new TextEncoder().encode(frame))
      controller.close()
    },
  })
  vi.stubGlobal('fetch', vi.fn(async () => new Response(body, { status: 200 })))
}

async function collect(baseUrl = 'http://rag.test/v1') {
  const provider = new OpenAICompatibleProvider({ baseUrl, timeoutMs: 5000 })
  const parts: string[] = []
  for await (const part of provider.streamCompletion({
    model: 'llama3.1',
    messages: [{ role: 'user', content: 'hi' }],
  })) {
    parts.push(part)
  }
  return parts.join('')
}

afterEach(() => vi.unstubAllGlobals())

describe('OpenAI-compatible streams', () => {
  it('report the passages a final chunk cites, without adding them to the text', async () => {
    const citations = [{ index: 1, title: 'Policy.pdf', page: 2, snippet: 'Remote work is allowed.' }]
    serve(
      chunk('Yes [1].'),
      `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], citations })}\n\n`,
      'data: [DONE]\n\n',
    )
    const onSources = vi.fn()
    const provider = new OpenAICompatibleProvider({ baseUrl: 'http://rag.test/v1', timeoutMs: 5000 })
    const parts: string[] = []
    for await (const part of provider.streamCompletion({
      model: 'llama3.1',
      messages: [{ role: 'user', content: 'hi' }],
      onSources,
    })) {
      parts.push(part)
    }
    expect(parts.join('')).toBe('Yes [1].')
    expect(onSources).toHaveBeenCalledOnce()
    expect(onSources).toHaveBeenCalledWith(citations)
  })

  it('return the answer when the stream finishes with [DONE]', async () => {
    serve(chunk('grounded '), chunk('answer'), 'data: [DONE]\n\n')
    await expect(collect()).resolves.toBe('grounded answer')
  })

  it('fail on an error event with an app-owned message', async () => {
    serve(chunk('grounded '), `data: ${JSON.stringify({ error: { message: ERROR_CANARY } })}\n\n`)
    await expect(collect()).rejects.toMatchObject({
      code: 'upstream_error',
      message: 'The upstream service could not complete the request',
    })
  })

  it('fail when the stream stops before [DONE], instead of keeping half an answer', async () => {
    serve(chunk('grounded '))
    await expect(collect()).rejects.toMatchObject({ code: 'upstream_error' })
  })
})

describe('upstream model request failures', () => {
  it.each([
    [500, 'upstream_error', 502, 'The upstream service could not complete the request'],
    [429, 'rate_limited', 429, 'The service is receiving too many requests. Try again shortly.'],
  ])('maps HTTP %i by status without reading its body', async (status, code, publicStatus, message) => {
    const response = Response.json({ error: { message: ERROR_CANARY } }, { status })
    const text = vi.spyOn(response, 'text')
    const json = vi.spyOn(response, 'json')
    vi.stubGlobal('fetch', vi.fn(async () => response))

    await expect(collect()).rejects.toMatchObject({ code, status: publicStatus, message })
    expect(text).not.toHaveBeenCalled()
    expect(json).not.toHaveBeenCalled()
  })

  it('omits configured URLs and transport diagnostics when the service is down', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new Error(ERROR_CANARY)
    }))
    await expect(collect('http://internal-model.test/v1')).rejects.toMatchObject({
      code: 'upstream_unavailable',
      message: 'The upstream service is unreachable',
    })
  })
})

describe('acting in a workspace', () => {
  it('sends X-Workspace-Id on chat and model calls when given one', async () => {
    const seen: Array<string | null> = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) => {
        seen.push(new Headers(init.headers).get('x-workspace-id'))
        if (url.endsWith('/models')) return new Response(JSON.stringify({ data: [{ id: 'llama3.1' }] }))
        return new Response(chunk('ok') + 'data: [DONE]\n\n')
      }),
    )
    const provider = new OpenAICompatibleProvider({ baseUrl: 'http://core.test/v1', timeoutMs: 5000 })
    await provider.listModels({ authorization: 't', workspaceId: 'ws-1' })
    for await (const _ of provider.streamCompletion({
      model: 'llama3.1',
      messages: [{ role: 'user', content: 'hi' }],
      authorization: 't',
      workspaceId: 'ws-1',
    })) {
      // drain
    }
    await provider.listModels({ authorization: 't' })
    expect(seen).toEqual(['ws-1', 'ws-1', null])
  })
})

describe('token usage', () => {
  const sse = (...frames: string[]) => frames.join('')
  const usageFrame = (usage: unknown, extra: Record<string, unknown> = {}) =>
    `data: ${JSON.stringify({ choices: [], usage, ...extra })}\n\n`

  async function drain(provider: OpenAICompatibleProvider, onUsage = vi.fn(), onSources = vi.fn()) {
    const parts: string[] = []
    for await (const part of provider.streamCompletion({
      model: 'llama3.1',
      messages: [{ role: 'user', content: 'hi' }],
      onUsage,
      onSources,
    })) {
      parts.push(part)
    }
    return parts
  }

  function recordBodies(responses: Array<() => Response>) {
    const bodies: Array<Record<string, unknown>> = []
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>)
      const next = responses.shift()
      if (!next) throw new Error('unexpected fetch')
      return next()
    })
    vi.stubGlobal('fetch', fetchMock)
    return { bodies, fetchMock }
  }

  const provider = () => new OpenAICompatibleProvider({ baseUrl: 'http://usage.test/v1', timeoutMs: 5000 })

  it('sends stream_options.include_usage', async () => {
    const { bodies } = recordBodies([() => new Response(sse(chunk('ok'), 'data: [DONE]\n\n'))])
    await drain(provider())
    expect(bodies[0]?.stream_options).toEqual({ include_usage: true })
  })

  it('reports usage from a final chunk with empty choices', async () => {
    recordBodies([
      () =>
        new Response(
          sse(chunk('Hi'), usageFrame({ prompt_tokens: 12, completion_tokens: 3 }), 'data: [DONE]\n\n'),
        ),
    ])
    const onUsage = vi.fn()
    await expect(drain(provider(), onUsage)).resolves.toEqual(['Hi'])
    expect(onUsage).toHaveBeenCalledOnce()
    expect(onUsage).toHaveBeenCalledWith({ promptTokens: 12, completionTokens: 3 })
  })

  it('reports usage alongside citations', async () => {
    const citations = [{ index: 1, title: 'Policy.pdf', page: 2, snippet: 'Remote work is allowed.' }]
    const final = `data: ${JSON.stringify({
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
      usage: { prompt_tokens: 40, completion_tokens: 9, total_tokens: 49 },
      citations,
    })}\n\n`
    recordBodies([() => new Response(sse(chunk('Yes [1].'), final, 'data: [DONE]\n\n'))])
    const onUsage = vi.fn()
    const onSources = vi.fn()
    await drain(provider(), onUsage, onSources)
    expect(onSources).toHaveBeenCalledWith(citations)
    expect(onUsage).toHaveBeenCalledWith({ promptTokens: 40, completionTokens: 9 })
  })

  it('ignores negative, fractional or non-numeric counts', async () => {
    recordBodies([
      () =>
        new Response(
          sse(
            chunk('a'),
            usageFrame({ prompt_tokens: -1, completion_tokens: 2.5 }),
            usageFrame({ prompt_tokens: 7, completion_tokens: 'x' }),
            'data: [DONE]\n\n',
          ),
        ),
    ])
    const onUsage = vi.fn()
    await drain(provider(), onUsage)
    expect(onUsage).toHaveBeenCalledOnce()
    expect(onUsage).toHaveBeenCalledWith({ promptTokens: 7, completionTokens: null })
  })

  it('retries once without stream_options when the backend returns 400', async () => {
    const { bodies, fetchMock } = recordBodies([
      () => new Response('bad', { status: 400 }),
      () => new Response(sse(chunk('ok'), 'data: [DONE]\n\n')),
      () => new Response(sse(chunk('again'), 'data: [DONE]\n\n')),
    ])
    const p = provider()
    await expect(drain(p)).resolves.toEqual(['ok'])
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(bodies[0]).toHaveProperty('stream_options')
    expect(bodies[1]).not.toHaveProperty('stream_options')

    await expect(drain(p)).resolves.toEqual(['again'])
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(bodies[2]).not.toHaveProperty('stream_options')
  })

  it('keeps asking for usage after a 400 that was not about stream_options', async () => {
    const { bodies, fetchMock } = recordBodies([
      () => new Response('bad', { status: 400 }),
      () => new Response('bad', { status: 400 }),
      () => new Response(sse(chunk('ok'), 'data: [DONE]\n\n')),
    ])
    const p = provider()
    await expect(drain(p)).rejects.toMatchObject({ code: 'upstream_error' })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    await expect(drain(p)).resolves.toEqual(['ok'])
    expect(bodies[2]).toHaveProperty('stream_options')
  })

  it('refuses redirects even for non-internal OpenAI-compatible backends', async () => {
    const fetchMock = vi.fn(async () => Response.json({ data: [{ id: 'gpt-4o-mini' }] }))
    vi.stubGlobal('fetch', fetchMock)

    const p = new OpenAICompatibleProvider({
      baseUrl: 'https://api.example.com/v1',
      timeoutMs: 5000,
    })
    await p.listModels()
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.example.com/v1/models',
      expect.objectContaining({ redirect: 'error' }),
    )
  })
})
