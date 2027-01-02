// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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

describe('AUTH_SECRET', () => {
  it.each([
    // What web/.env.example used to ship: 45 characters, so length alone let it through.
    'replace-me-with-at-least-32-random-characters',
    'REPLACE_ME_with_at_least_32_random_characters',
    'changeme-changeme-changeme-changeme-changeme',
  ])('refuses the placeholder %s', async (value) => {
    const getEnv = await loadWith({ AUTH_SECRET: value })
    expect(() => getEnv()).toThrow(/AUTH_SECRET is a placeholder/)
  })

  it.each(['', 'too-short'])('refuses %j as too short', async (value) => {
    const getEnv = await loadWith({ AUTH_SECRET: value })
    expect(() => getEnv()).toThrow(/AUTH_SECRET must be at least 32 characters/)
  })

  it('accepts a generated secret', async () => {
    const secret = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64')
    const env = (await loadWith({ AUTH_SECRET: secret }))()
    expect(env.AUTH_SECRET).toBe(secret)
  })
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

describe('REDIS_URL secret loading', () => {
  it('reads REDIS_URL from REDIS_URL_FILE when REDIS_URL is unset', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ldk-env-'))
    try {
      const secretFile = join(dir, 'redis_url')
      writeFileSync(secretFile, 'redis://:secret@redis:6379/0\n', 'utf8')
      vi.stubEnv('REDIS_URL', '')
      const env = (await loadWith({ REDIS_URL_FILE: secretFile }))()
      expect(env.REDIS_URL).toBe('redis://:secret@redis:6379/0')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('branding settings', () => {
  it('leaves branding values undefined when unset or blank', async () => {
    const env = (await loadWith({
      APP_NAME: '',
      APP_TAGLINE: '   ',
      ASSISTANT_NAME: '',
      APP_LOGO_URL: '',
      APP_ACCENT_COLOR: '',
    }))()
    expect(env.APP_NAME).toBeUndefined()
    expect(env.APP_TAGLINE).toBeUndefined()
    expect(env.ASSISTANT_NAME).toBeUndefined()
    expect(env.APP_LOGO_URL).toBeUndefined()
    expect(env.APP_ACCENT_COLOR).toBeUndefined()
  })

  it('accepts valid branding values and normalizes short hex accents', async () => {
    const env = (await loadWith({
      APP_NAME: 'Acme AI',
      APP_TAGLINE: 'Private workspace for Acme',
      ASSISTANT_NAME: 'Acme Bot',
      APP_LOGO_URL: '/brand/acme.svg',
      APP_ACCENT_COLOR: '#047857',
    }))()
    expect(env.APP_NAME).toBe('Acme AI')
    expect(env.APP_TAGLINE).toBe('Private workspace for Acme')
    expect(env.ASSISTANT_NAME).toBe('Acme Bot')
    expect(env.APP_LOGO_URL).toBe('/brand/acme.svg')
    expect(env.APP_ACCENT_COLOR).toBe('#047857')
  })

  it('refuses unsafe logo URLs', async () => {
    for (const bad of ['javascript:alert(1)', '//evil.example/logo.svg', 'data:image/svg+xml,<svg/>']) {
      const getEnv = await loadWith({ APP_LOGO_URL: bad })
      expect(() => getEnv(), bad).toThrow(/APP_LOGO_URL/)
    }
  })

  it('refuses inaccessible or malformed accent colours', async () => {
    for (const bad of ['#fde047', '#111827', 'red']) {
      const getEnv = await loadWith({ APP_ACCENT_COLOR: bad })
      expect(() => getEnv(), bad).toThrow(/APP_ACCENT_COLOR/)
    }
  })
})

describe('server URL schemes', () => {
  const urlKeys = [
    'AUTH_URL',
    'AUTH_KEYCLOAK_ISSUER',
    'AUTH_KEYCLOAK_INTERNAL_ISSUER',
    'LLM_BASE_URL',
    'CORE_API_URL',
    'RAG_SERVICE_URL',
    'LLM_SERVICE_URL',
    'GRAFANA_URL',
  ] as const

  it.each(urlKeys)('refuses non-http(s) schemes for %s', async (key) => {
    for (const bad of ['file:///etc/passwd', 'ftp://internal.test/api', 'javascript:alert(1)']) {
      const getEnv = await loadWith({ [key]: bad })
      expect(() => getEnv(), `${key}=${bad}`).toThrow(/Must use http:\/\/ or https:\/\//)
    }
  })

  it('accepts http and https URLs', async () => {
    const env = (
      await loadWith({
        AUTH_URL: 'https://chat.example.com',
        LLM_BASE_URL: 'http://rag-service:8020/v1',
        CORE_API_URL: 'https://core-api.example.com',
        GRAFANA_URL: 'https://grafana.example.com',
      })
    )()
    expect(env.AUTH_URL).toBe('https://chat.example.com')
    expect(env.LLM_BASE_URL).toBe('http://rag-service:8020/v1')
    expect(env.CORE_API_URL).toBe('https://core-api.example.com')
    expect(env.GRAFANA_URL).toBe('https://grafana.example.com')
  })
})
