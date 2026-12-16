// @vitest-environment node
import net from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { clientKey, enforceRateLimit, rateLimit } from './rate-limit'

function req(headers: Record<string, string>): Request {
  return new Request('http://localhost/api', { headers })
}

afterEach(() => {
  delete process.env.REDIS_URL
  vi.useRealTimers()
})

describe('clientKey', () => {
  it('prefers X-Real-IP over the first X-Forwarded-For entry', () => {
    const r = req({ 'x-real-ip': '10.0.0.7', 'x-forwarded-for': '1.1.1.1, 10.0.0.7' })
    expect(clientKey(r, 'register')).toBe('register:10.0.0.7')
  })

  it('uses the last X-Forwarded-For entry when X-Real-IP is absent', () => {
    const r = req({ 'x-forwarded-for': '1.1.1.1, 2.2.2.2, 10.0.0.7' })
    expect(clientKey(r, 'register')).toBe('register:10.0.0.7')
  })

  it('falls back to unknown without proxy headers', () => {
    expect(clientKey(req({}), 'register')).toBe('register:unknown')
  })
})

describe('rateLimit with a client-chosen X-Forwarded-For', () => {
  it('keeps spoofed XFF values in one bucket when X-Real-IP is the same', async () => {
    let allowed = 0
    for (let i = 0; i < 5; i++) {
      const r = req({
        'x-real-ip': '10.0.0.7',
        'x-forwarded-for': `1.1.1.${i}`,
      })
      if ((await rateLimit(clientKey(r, 'register'), 5, 60_000)).ok) allowed++
    }
    expect(allowed).toBe(5)
    const again = await rateLimit(clientKey(req({ 'x-real-ip': '10.0.0.7' }), 'register'), 5, 60_000)
    expect(again.ok).toBe(false)
    expect(again.retryAfterSeconds).toBeGreaterThan(0)
  })
})

describe('token-bucket refill and per-user/per-IP enforcement', () => {
  it('refills tokens continuously over time', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-15T00:00:00Z'))
    const key = 'token-refill:user-1'
    expect((await rateLimit(key, 2, 10_000)).ok).toBe(true)
    expect((await rateLimit(key, 2, 10_000)).ok).toBe(true)
    const blocked = await rateLimit(key, 2, 10_000)
    expect(blocked.ok).toBe(false)
    expect(blocked.retryAfterSeconds).toBe(5)

    vi.setSystemTime(new Date('2026-12-15T00:00:05Z'))
    expect((await rateLimit(key, 2, 10_000)).ok).toBe(true)
  })

  it('evaluates Redis Lua script via RESP2 when REDIS_URL is configured and fails over if down', async () => {
    const calls: string[] = []
    const server = net.createServer((socket) => {
      socket.on('data', (chunk) => {
        calls.push(chunk.toString('utf8'))
        socket.write('*3\r\n:0\r\n:0\r\n$2\r\n12\r\n')
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const addr = server.address()
    if (!addr || typeof addr === 'string') throw new Error('Expected TCP port')
    process.env.REDIS_URL = `redis://127.0.0.1:${addr.port}/0`

    try {
      const decision = await enforceRateLimit('ingest', ['user:u1', 'ip:10.0.0.1'])
      expect(decision).toEqual({ ok: false, remaining: 0, retryAfterSeconds: 12 })
      expect(calls[0]).toContain('EVAL')
      expect(calls[0]).toContain('ldk:rl:ingest:user:u1')
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }

    // With Redis gone, rateLimit falls back cleanly instead of throwing.
    const fallback = await rateLimit('fallback:u1', 2, 60_000)
    expect(fallback.ok).toBe(true)
  })
})
