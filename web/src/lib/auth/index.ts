import { PrismaAdapter } from '@auth/prisma-adapter'
import bcrypt from 'bcryptjs'
import { createHash } from 'node:crypto'
import NextAuth, { customFetch, type NextAuthConfig } from 'next-auth'
import Credentials from 'next-auth/providers/credentials'
import GitHub from 'next-auth/providers/github'
import Google from 'next-auth/providers/google'
import Keycloak from 'next-auth/providers/keycloak'

import { authConfig } from '@/lib/auth/config'
import { rewritingFetch } from '@/lib/auth/rewriting-fetch'
import { db } from '@/lib/db'
import { getEnv } from '@/lib/env'
import { authorizePassword } from '@/server/identity/password-sign-in'
import { allowSignIn } from '@/server/identity/registration'
import { getSsoProviders, type SsoProviderConfig } from '@/server/identity/sso-providers'

const BCRYPT_ROUNDS = 12

/**
 * Compared against when no user row exists, so a wrong email and a wrong
 * password take the same amount of time and the endpoint does not leak which
 * addresses are registered.
 */
const DUMMY_HASH = '$2a$12$M4d1x8Vd4bYvUq1JzPPPyeaJXwqQ0oR4YyU2vD4xNQZbkOJ4ktYAe'

export async function hashPassword(plain: string): Promise<string> {
  return bcrypt.hash(plain, BCRYPT_ROUNDS)
}

export async function verifyPassword(plain: string, hash: string): Promise<boolean> {
  return bcrypt.compare(plain, hash)
}

const password = Credentials({
  id: 'credentials',
  name: 'Email and password',
  credentials: {
    email: { label: 'Email', type: 'email' },
    password: { label: 'Password', type: 'password' },
  },
  authorize(raw, request) {
    return authorizePassword(raw, request, {
      findUser: (email) => db.user.findUnique({ where: { email } }),
      compare: (plain, hash) => bcrypt.compare(plain, hash),
      dummyHash: DUMMY_HASH,
    })
  },
})

function buildSsoProvider(config: SsoProviderConfig): NextAuthConfig['providers'][number] {
  const { id, name, clientId, clientSecret, issuer, internalIssuer } = config
  // Keep Auth.js's default protection against linking by email.
  if (issuer === null) {
    return id === 'github' ? GitHub({ clientId, clientSecret }) : Google({ clientId, clientSecret })
  }

  return Keycloak({
    id,
    name,
    clientId,
    clientSecret,
    issuer,
    ...(internalIssuer && internalIssuer !== issuer
      ? { [customFetch]: rewritingFetch(issuer.replace(/\/$/, ''), internalIssuer) }
      : {}),
    // Legacy Keycloak accounts already store the subject directly. For managed
    // OIDC, include the issuer so changing it cannot reuse another issuer's accounts.
    ...(id !== 'keycloak'
      ? {
          checks: ['pkce', 'state', 'nonce'],
          profile(profile) {
            if (typeof profile.sub !== 'string' || !profile.sub) {
              throw new Error('OIDC profile is missing a subject')
            }
            return {
              id: createHash('sha256')
                .update(JSON.stringify([issuer, profile.sub]))
                .digest('base64url'),
              name: profile.name ?? profile.nickname ?? profile.preferred_username,
              email: profile.email,
              image: profile.picture,
            }
          },
        }
      : {}),
  })
}

const serverConfig = {
  ...authConfig,
  adapter: PrismaAdapter(db),
  providers: [password],
  callbacks: {
    ...authConfig.callbacks,
    // Runs before the adapter creates a user and applies registration policy.
    signIn: ({ account, user }) => allowSignIn(account, user.email),
  },
  secret: getEnv().AUTH_SECRET,
} satisfies NextAuthConfig

// Reading or ending a JWT session has no dependency on provider settings.
export const { auth, signOut } = NextAuth(serverConfig)

// Read the active provider configuration again at sign-in and callback time.
export const { handlers, signIn } = NextAuth(async () => ({
  ...serverConfig,
  providers: [password, ...(await getSsoProviders()).map(buildSsoProvider)],
}))

/** Which external sign-in buttons the UI should offer. */
export async function oauthProvidersEnabled(): Promise<Pick<SsoProviderConfig, 'id' | 'name'>[]> {
  return (await getSsoProviders()).map(({ id, name }) => ({ id, name }))
}
