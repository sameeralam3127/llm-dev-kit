// @vitest-environment node
import { generateKeyPair, SignJWT } from 'jose'
import { NextRequest } from 'next/server'
import type { NextAuthConfig } from 'next-auth'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  providers: [] as Array<{
    id: string
    name: string
    clientId: string
    clientSecret: string
    issuer: string | null
    internalIssuer: string | null
  }>,
  findUser: vi.fn(),
  createUser: vi.fn(async ({ data }: { data: object }) => ({ ...data, id: 'local-user' })),
  linkAccount: vi.fn(async ({ data }: { data: { provider: string; providerAccountId: string } }) => data),
}))

// NextAuth's Next.js wrapper uses extensionless imports handled by Next's
// bundler. Exercise the real Auth.js handlers directly in this Node test.
vi.mock('next-auth', async () => {
  const { Auth, customFetch } = await import('@auth/core')
  const { CredentialsSignin } = await import('@auth/core/errors')
  return {
    customFetch,
    CredentialsSignin,
    default(config: NextAuthConfig | (() => Promise<NextAuthConfig>)) {
      const run = async (request: Request) => Auth(request, {
        ...(typeof config === 'function' ? await config() : config),
        basePath: '/api/auth',
      })
      return { handlers: { GET: run, POST: run } }
    },
  }
})
vi.mock('@/lib/db', () => ({
  db: {
    user: {
      findUnique: state.findUser,
      create: state.createUser,
    },
    account: { findUnique: async () => null, create: state.linkAccount },
  },
}))
vi.mock('@/lib/env', () => ({
  getEnv: () => ({ AUTH_SECRET: 'auth-integration-test-secret-32-chars', ALLOW_REGISTRATION: true }),
}))
vi.mock('@/server/identity/sso-providers', () => ({ getSsoProviders: async () => state.providers }))

import { handlers } from './index'

const APP = 'https://app.example.test'

function jar(response: Response): string {
  return response.headers.getSetCookie().map((cookie) => cookie.split(';', 1)[0]).join('; ')
}

async function providerIds(): Promise<string[]> {
  const res = await handlers.GET(new NextRequest(`${APP}/api/auth/providers`))
  expect(res.status).toBe(200)
  return Object.keys(await res.json())
}

interface OidcProvider {
  id: string
  issuer: string
  clientId: string
}

/**
 * Runs a whole sign-in through a custom OIDC provider, with `fetch` answering
 * as its issuer, and returns the callback response.
 */
async function oidcSignIn(provider: OidcProvider, claims: { sub: string; email: string }) {
  const { privateKey } = await generateKeyPair('RS256')
  // Auth0 writes its issuer with a trailing slash; endpoints hang off the base.
  const base = provider.issuer.replace(/\/$/, '')
  let nonce: string | null = null
  vi.stubGlobal('fetch', async (input: URL | Request | string) => {
    const url = input instanceof Request ? input.url : String(input)
    if (url === `${base}/.well-known/openid-configuration`) {
      return Response.json({
        issuer: provider.issuer,
        authorization_endpoint: `${base}/authorize`,
        token_endpoint: `${base}/token`,
        userinfo_endpoint: `${base}/userinfo`,
        code_challenge_methods_supported: ['S256'],
      })
    }
    expect(url).toBe(`${base}/token`)
    const idToken = await new SignJWT({ name: 'SSO User', email: claims.email, email_verified: true, ...(nonce ? { nonce } : {}) })
      .setProtectedHeader({ alg: 'RS256' })
      .setIssuer(provider.issuer)
      .setSubject(claims.sub)
      .setAudience(provider.clientId)
      .setIssuedAt()
      .setExpirationTime('5 minutes')
      .sign(privateKey)
    return Response.json({ access_token: 'access', token_type: 'Bearer', id_token: idToken })
  })

  const csrf = await handlers.GET(new NextRequest(`${APP}/api/auth/csrf`))
  const { csrfToken } = (await csrf.json()) as { csrfToken: string }
  const start = await handlers.POST(new NextRequest(`${APP}/api/auth/signin/${provider.id}`, {
    method: 'POST',
    headers: { Cookie: jar(csrf) },
    body: new URLSearchParams({ csrfToken, callbackUrl: APP }),
  }))
  const authorize = new URL(start.headers.get('location')!)
  expect(authorize.origin + authorize.pathname).toBe(`${base}/authorize`)
  expect(authorize.searchParams.get('redirect_uri')).toBe(`${APP}/api/auth/callback/${provider.id}`)
  nonce = authorize.searchParams.get('nonce')

  const callback = new URL(`${APP}/api/auth/callback/${provider.id}`)
  callback.searchParams.set('code', 'test-code')
  callback.searchParams.set('state', authorize.searchParams.get('state') ?? '')
  return handlers.GET(new NextRequest(callback, {
    headers: { Cookie: [jar(csrf), jar(start)].filter(Boolean).join('; ') },
  }))
}

beforeEach(() => {
  state.providers = []
  state.findUser.mockReset().mockResolvedValue(null)
  state.createUser.mockClear()
  state.linkAccount.mockClear()
  vi.stubEnv('AUTH_URL', APP)
  vi.stubEnv('AUTH_SECRET', 'auth-integration-test-secret-32-chars')
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('configurable OAuth sign-in', () => {
  it('refreshes the public provider list on the next request without exposing secrets', async () => {
    expect(await providerIds()).toEqual(['credentials'])
    state.providers = ['github', 'google'].map((id) => ({
      id,
      name: id,
      clientId: `${id}-client`,
      clientSecret: `${id}-secret`,
      issuer: null,
      internalIssuer: null,
    }))

    const res = await handlers.GET(new NextRequest(`${APP}/api/auth/providers`))
    const body = await res.text()
    expect(Object.keys(JSON.parse(body))).toEqual(['credentials', 'github', 'google'])
    expect(body).not.toContain('github-secret')
    expect(body).not.toContain('google-secret')

    state.providers = state.providers.filter(({ id }) => id !== 'github')
    expect(await providerIds()).toEqual(['credentials', 'google'])
  })

  it.each([
    { case: 'refuses to link a Google account by email', existingAccount: true },
    { case: 'creates a regular account for a new Google user', existingAccount: false },
  ])('$case', async ({ existingAccount }) => {
    const issuer = 'https://accounts.google.com'
    const clientId = 'google-client'
    const email = 'admin@example.test'
    const { privateKey } = await generateKeyPair('RS256')
    state.providers = [{ id: 'google', name: 'Google', clientId, clientSecret: 'google-secret', issuer: null, internalIssuer: null }]
    if (existingAccount) state.findUser.mockResolvedValue({ id: 'existing-admin', email, role: 'admin' })
    const idToken = await new SignJWT({ name: 'Google User', email, email_verified: true })
      .setProtectedHeader({ alg: 'RS256' })
      .setIssuer(issuer)
      .setSubject('google-subject')
      .setAudience(clientId)
      .setIssuedAt()
      .setExpirationTime('5 minutes')
      .sign(privateKey)
    vi.stubGlobal('fetch', async (input: URL | Request | string) => {
      const url = input instanceof Request ? input.url : String(input)
      if (url === `${issuer}/.well-known/openid-configuration`) {
        return Response.json({
          issuer,
          authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: `${issuer}/token`,
          userinfo_endpoint: `${issuer}/userinfo`,
          code_challenge_methods_supported: ['S256'],
        })
      }
      expect(url).toBe(`${issuer}/token`)
      return Response.json({ access_token: 'access', token_type: 'Bearer', id_token: idToken })
    })

    const csrf = await handlers.GET(new NextRequest(`${APP}/api/auth/csrf`))
    const { csrfToken } = (await csrf.json()) as { csrfToken: string }
    const start = await handlers.POST(new NextRequest(`${APP}/api/auth/signin/google`, {
      method: 'POST',
      headers: { Cookie: jar(csrf) },
      body: new URLSearchParams({ csrfToken, callbackUrl: APP }),
    }))
    const authorize = new URL(start.headers.get('location')!)
    expect(authorize.searchParams.get('code_challenge')).toBeTruthy()

    const result = await handlers.GET(new NextRequest(`${APP}/api/auth/callback/google?code=test-code`, {
      headers: { Cookie: [jar(csrf), jar(start)].filter(Boolean).join('; ') },
    }))
    if (existingAccount) {
      expect(result.headers.get('location')).toContain('error=OAuthAccountNotLinked')
      expect(jar(result)).not.toContain('authjs.session-token=')
      expect(state.linkAccount).not.toHaveBeenCalled()
      expect(state.createUser).not.toHaveBeenCalled()
    } else {
      expect(result.headers.get('location')).toBe(APP)
      expect(jar(result)).toContain('authjs.session-token=')
      expect(state.linkAccount).toHaveBeenCalledTimes(1)
      expect(state.createUser).toHaveBeenCalledWith({
        data: { name: 'Google User', email, emailVerified: null },
      })
    }
  })

  it('separates account identities for the same subject from different OIDC issuers', async () => {
    const { privateKey } = await generateKeyPair('RS256')
    const id = 'oidc-company'
    const clientId = 'company-client'
    const clientSecret = 'company-secret'
    const subject = 'provider-subject-42'

    async function signIn(issuer: string) {
      state.providers = [{ id, name: 'Company', clientId, clientSecret, issuer, internalIssuer: null }]
      let nonce: string | null = null
      vi.stubGlobal('fetch', async (input: URL | Request | string) => {
        const url = input instanceof Request ? input.url : String(input)
        if (url === `${issuer}/.well-known/openid-configuration`) {
          return Response.json({
            issuer,
            authorization_endpoint: `${issuer}/authorize`,
            token_endpoint: `${issuer}/token`,
            userinfo_endpoint: `${issuer}/userinfo`,
            code_challenge_methods_supported: ['S256'],
          })
        }
        expect(url).toBe(`${issuer}/token`)
        const idToken = await new SignJWT({ name: 'Company User', email: 'company@example.test', email_verified: true, ...(nonce ? { nonce } : {}) })
          .setProtectedHeader({ alg: 'RS256' })
          .setIssuer(issuer)
          .setSubject(subject)
          .setAudience(clientId)
          .setIssuedAt()
          .setExpirationTime('5 minutes')
          .sign(privateKey)
        return Response.json({ access_token: 'access', token_type: 'Bearer', id_token: idToken })
      })

      const csrf = await handlers.GET(new NextRequest(`${APP}/api/auth/csrf`))
      const { csrfToken } = (await csrf.json()) as { csrfToken: string }
      const start = await handlers.POST(new NextRequest(`${APP}/api/auth/signin/${id}`, {
        method: 'POST',
        headers: { Cookie: jar(csrf) },
        body: new URLSearchParams({ csrfToken, callbackUrl: APP }),
      }))
      const authorize = new URL(start.headers.get('location')!)
      expect(authorize.origin + authorize.pathname).toBe(`${issuer}/authorize`)
      expect(authorize.searchParams.get('redirect_uri')).toBe(`${APP}/api/auth/callback/${id}`)
      expect(authorize.searchParams.get('code_challenge')).toBeTruthy()
      nonce = authorize.searchParams.get('nonce')
      expect(nonce).toBeTruthy()

      const callback = new URL(`${APP}/api/auth/callback/${id}`)
      callback.searchParams.set('code', 'test-code')
      expect(authorize.searchParams.get('state')).toBeTruthy()
      callback.searchParams.set('state', authorize.searchParams.get('state')!)
      const result = await handlers.GET(new NextRequest(callback, {
        headers: { Cookie: [jar(csrf), jar(start)].filter(Boolean).join('; ') },
      }))
      expect(result.headers.get('location')).toBe(APP)
      expect(jar(result)).toContain('authjs.session-token=')
      const linked = state.linkAccount.mock.lastCall?.[0].data
      expect(linked).toMatchObject({ provider: id })
      return linked?.providerAccountId
    }

    const first = await signIn('https://issuer-one.example.test')
    const second = await signIn('https://issuer-two.example.test')
    expect(first).toEqual(expect.any(String))
    expect(second).toEqual(expect.any(String))
    expect(first).not.toBe(subject)
    expect(second).not.toBe(first)
    expect(state.linkAccount).toHaveBeenCalledTimes(2)
  })

  // As saved by the Microsoft Entra ID and Auth0 presets.
  const entra = {
    id: 'oidc-entra',
    issuer: 'https://login.microsoftonline.com/00000000-0000-0000-0000-000000000001/v2.0',
    clientId: 'entra-client',
  }
  const auth0 = { id: 'oidc-auth0', issuer: 'https://company.us.auth0.com/', clientId: 'auth0-client' }
  const configured = (provider: OidcProvider, name: string) => ({
    ...provider,
    name,
    clientSecret: `${provider.id}-secret`,
    internalIssuer: null,
  })

  it('offers two OpenID Connect providers at once and signs in through each', async () => {
    state.providers = [configured(entra, 'Microsoft'), configured(auth0, 'Auth0')]
    expect(await providerIds()).toEqual(['credentials', 'oidc-entra', 'oidc-auth0'])

    const accounts: string[] = []
    for (const provider of [entra, auth0]) {
      const result = await oidcSignIn(provider, { sub: 'same-subject', email: `${provider.id}@example.test` })
      expect(result.headers.get('location')).toBe(APP)
      expect(jar(result)).toContain('authjs.session-token=')
      const linked = state.linkAccount.mock.lastCall?.[0].data
      expect(linked).toMatchObject({ provider: provider.id })
      accounts.push(linked!.providerAccountId)
    }
    expect(new Set(accounts).size).toBe(2)
  })

  it('refuses to link an OpenID Connect account to an existing user by email', async () => {
    const email = 'admin@example.test'
    state.providers = [configured(entra, 'Microsoft')]
    state.findUser.mockResolvedValue({ id: 'existing-admin', email, role: 'admin' })

    const result = await oidcSignIn(entra, { sub: 'attacker-subject', email })
    expect(result.headers.get('location')).toContain('error=OAuthAccountNotLinked')
    expect(jar(result)).not.toContain('authjs.session-token=')
    expect(state.linkAccount).not.toHaveBeenCalled()
    expect(state.createUser).not.toHaveBeenCalled()
  })
})
