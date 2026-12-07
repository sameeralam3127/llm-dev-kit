// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'

const BASE = {
  DATABASE_URL: 'file:./test.db',
  // Any 32+ characters pass validation; built here so it is plainly not a real secret.
  AUTH_SECRET: 'x'.repeat(32),
}

/** getEnv() caches, so each case loads a fresh copy of the module. */
async function loadWith(extra: Record<string, string>) {
  vi.resetModules()
  for (const [key, value] of Object.entries({ ...BASE, ...extra })) vi.stubEnv(key, value)
  const { getEnv } = await import('./env')
  return getEnv
}

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('retention settings', () => {
  const names = ['RETENTION_CHAT_DAYS', 'SHARE_LINK_TTL_DAYS', 'API_KEY_MAX_AGE_DAYS'] as const

  it('are off (0) when unset or empty, as Compose passes an unset variable', async () => {
    const env = (await loadWith(Object.fromEntries(names.map((n) => [n, '']))))()
    for (const name of names) expect(env[name]).toBe(0)
  })

  it('read a whole number of days', async () => {
    const env = (await loadWith({ RETENTION_CHAT_DAYS: '365', SHARE_LINK_TTL_DAYS: '30' }))()
    expect(env.RETENTION_CHAT_DAYS).toBe(365)
    expect(env.SHARE_LINK_TTL_DAYS).toBe(30)
  })

  it.each(['-1', '1.5', 'forever'])('refuse %s', async (value) => {
    const getEnv = await loadWith({ API_KEY_MAX_AGE_DAYS: value })
    expect(() => getEnv()).toThrow(/API_KEY_MAX_AGE_DAYS/)
  })
})
