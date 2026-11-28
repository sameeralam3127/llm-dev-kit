// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  env: {} as Record<string, string>,
  findMany: vi.fn(),
}))

vi.mock('@/lib/env', () => ({ getEnv: () => state.env }))
vi.mock('@/lib/db', () => ({ db: { ssoProvider: { findMany: state.findMany } } }))

import { seal } from './secret-box'
import { getSsoProviders, SSO_SECRET_PURPOSE } from './sso-providers'

beforeEach(() => {
  state.env = {}
  state.findMany.mockReset().mockResolvedValue([])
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
