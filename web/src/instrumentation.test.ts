// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'

/** What web/.env.example used to ship; public, so it must never start a server. */
const OLD_EXAMPLE_VALUE = ['replace', 'me', 'with', 'at', 'least', '32', 'random', 'characters'].join('-')

const ensureRolesStarted = vi.fn(async () => {})
const initializeTelemetry = vi.fn()
const resealSsoSecrets = vi.fn(async () => 0)
const ensureAuditTriggers = vi.fn(async () => {})
const startRetentionSchedule = vi.fn()
vi.mock('@/lib/db', () => ({
  db: { $transaction: async (fn: (tx: unknown) => Promise<void>) => fn({}) },
}))
vi.mock('@/server/observability', () => ({ initializeTelemetry }))
vi.mock('@/server/identity/admin', () => ({ ensureRolesStarted }))
vi.mock('@/server/identity/sso-providers', () => ({ resealSsoSecrets }))
vi.mock('@/server/audit', () => ({ ensureAuditTriggers }))
vi.mock('@/server/retention-schedule', () => ({ startRetentionSchedule }))

/** env.ts caches its parse, so each case loads fresh modules. */
async function registerWith(env: Record<string, string>) {
  vi.resetModules()
  vi.stubEnv('NEXT_RUNTIME', 'nodejs')
  vi.stubEnv('DATABASE_URL', 'file:./test.db')
  for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value)
  const { register } = await import('./instrumentation')
  return register()
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  initializeTelemetry.mockClear()
  ensureRolesStarted.mockClear()
  resealSsoSecrets.mockClear()
  ensureAuditTriggers.mockClear()
  startRetentionSchedule.mockClear()
})

describe('register', () => {
  it('stops the server when the configuration is invalid', async () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => {
      throw new Error('exited')
    }) as never)
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})

    await expect(registerWith({ AUTH_SECRET: OLD_EXAMPLE_VALUE })).rejects.toThrow('exited')

    expect(exit).toHaveBeenCalledWith(1)
    expect(logged.mock.calls.join(' ')).toMatch(/AUTH_SECRET is a placeholder/)
    expect(ensureRolesStarted).not.toHaveBeenCalled()
    expect(startRetentionSchedule).not.toHaveBeenCalled()
  })

  it('starts normally with a valid configuration', async () => {
    const exit = vi.spyOn(process, 'exit')
    await registerWith({ AUTH_SECRET: 'x'.repeat(32) })
    expect(exit).not.toHaveBeenCalled()
    expect(startRetentionSchedule).toHaveBeenCalled()
  })

  it('skips the check while next build prerenders', async () => {
    const exit = vi.spyOn(process, 'exit')
    await registerWith({ AUTH_SECRET: '', NEXT_PHASE: 'phase-production-build' })
    expect(exit).not.toHaveBeenCalled()
  })
})
