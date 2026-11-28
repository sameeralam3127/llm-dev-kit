// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  env: {} as Record<string, string>,
  findMany: vi.fn(),
  update: vi.fn(),
}))

vi.mock('@/lib/env', () => ({ getEnv: () => state.env }))
vi.mock('@/lib/db', () => ({ db: { ssoProvider: { findMany: state.findMany, update: state.update } } }))

import { open, seal } from './secret-box'
import {
  getSsoProviders,
  readSsoProviderSettings,
  resealSsoSecrets,
  SSO_SECRET_PURPOSE,
} from './sso-providers'

beforeEach(() => {
  state.env = {}
  state.findMany.mockReset().mockResolvedValue([])
  state.update.mockReset().mockResolvedValue({})
})

describe('environment defaults for sign-in', () => {
  it.each([
    { id: '', secret: '', enabled: false },
    { id: 'google-id', secret: '', enabled: false },
    { id: '', secret: 'google-secret', enabled: false },
    { id: 'google-id', secret: 'google-secret', enabled: true },
  ])('requires both Google credentials (enabled = $enabled)', async ({ id, secret, enabled }) => {
    state.env.AUTH_GOOGLE_ID = id
    state.env.AUTH_GOOGLE_SECRET = secret
    expect((await getSsoProviders()).map((provider) => provider.id)).toEqual(enabled ? ['google'] : [])
  })

  it('keeps the bundled Keycloak callback and honors an explicit admin disable', async () => {
    state.env = {
      AUTH_SECRET: 'keycloak-runtime-test-auth-secret',
      AUTH_KEYCLOAK_ID: 'keycloak-id',
      AUTH_KEYCLOAK_SECRET: 'keycloak-secret',
      AUTH_KEYCLOAK_ISSUER: 'https://example.test/realms/team',
      AUTH_KEYCLOAK_INTERNAL_ISSUER: 'http://keycloak:8080/realms/team',
    }
    expect(await getSsoProviders()).toMatchObject([{
      id: 'keycloak',
      issuer: 'https://example.test/realms/team',
      internalIssuer: 'http://keycloak:8080/realms/team',
    }])

    state.findMany.mockResolvedValue([{
      id: 'oidc',
      enabled: false,
      legacyKeycloak: true,
      clientId: 'keycloak-id',
      clientSecretCiphertext: seal('keycloak-secret', state.env.AUTH_SECRET!, SSO_SECRET_PURPOSE),
      issuer: 'https://example.test/realms/team',
    }])
    expect(await getSsoProviders()).toEqual([])
  })
})

const OLD = 'previous-auth-secret-for-rotation-tests-0123'
const NEW = 'current-auth-secret-for-rotation-tests-45678'

const companyRow = (ciphertext: string) => ({
  id: 'oidc-company',
  name: 'Company',
  enabled: true,
  legacyKeycloak: false,
  clientId: 'company-id',
  clientSecretCiphertext: ciphertext,
  issuer: 'https://login.example.com/realms/company',
  internalIssuer: null,
})

describe('a changed AUTH_SECRET', () => {
  it('keeps a saved secret usable when the old secret is given as AUTH_SECRET_PREVIOUS', async () => {
    state.env = { AUTH_SECRET: NEW, AUTH_SECRET_PREVIOUS: OLD }
    state.findMany.mockResolvedValue([companyRow(seal('company-secret', OLD, SSO_SECRET_PURPOSE))])
    expect(await getSsoProviders()).toMatchObject([{ id: 'oidc-company', clientSecret: 'company-secret' }])
  })

  it('reports a secret neither key opens as unreadable, instead of as missing', async () => {
    state.env = { AUTH_SECRET: NEW }
    state.findMany.mockResolvedValue([companyRow(seal('company-secret', OLD, SSO_SECRET_PURPOSE))])
    const company = (await readSsoProviderSettings()).find((provider) => provider.id === 'oidc-company')
    expect(company).toMatchObject({ enabled: false, clientSecret: null, secretStatus: 'unreadable' })
    expect(await getSsoProviders()).toEqual([])
  })

  it('re-encrypts secrets sealed with the previous key, and only those, keeping them encrypted', async () => {
    state.env = { AUTH_SECRET: NEW, AUTH_SECRET_PREVIOUS: OLD }
    const old = { ...companyRow(seal('old-secret', OLD, SSO_SECRET_PURPOSE)), id: 'oidc-old' }
    const current = { ...companyRow(seal('new-secret', NEW, SSO_SECRET_PURPOSE)), id: 'oidc-current' }
    const lost = { ...companyRow(seal('lost-secret', 'some-other-secret-nobody-has-0123456'.padEnd(40, 'x'), SSO_SECRET_PURPOSE)), id: 'oidc-lost' }
    state.findMany.mockResolvedValue([old, current, lost])

    expect(await resealSsoSecrets()).toBe(1)

    expect(state.update).toHaveBeenCalledTimes(1)
    const [{ where, data }] = state.update.mock.calls[0]!
    expect(where).toEqual({ id: 'oidc-old' })
    expect(data.clientSecretCiphertext).not.toContain('old-secret')
    expect(open(data.clientSecretCiphertext, NEW, SSO_SECRET_PURPOSE)).toBe('old-secret')
  })

  it('does nothing without AUTH_SECRET_PREVIOUS', async () => {
    state.env = { AUTH_SECRET: NEW }
    state.findMany.mockResolvedValue([companyRow(seal('company-secret', OLD, SSO_SECRET_PURPOSE))])
    expect(await resealSsoSecrets()).toBe(0)
    expect(state.update).not.toHaveBeenCalled()
  })
})
