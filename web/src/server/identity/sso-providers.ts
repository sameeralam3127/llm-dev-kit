import 'server-only'

import type { SsoProvider } from '@prisma/client'

import { db } from '@/lib/db'
import { getEnv } from '@/lib/env'
import { open, seal } from '@/server/identity/secret-box'
import {
  BUILT_IN_SSO_PROVIDER_IDS,
  isCustomSsoProviderId,
  isOidcSsoProvider,
  type SsoProviderId,
  type SsoProviderSettings,
} from '@/types/sso'

export const SSO_SECRET_PURPOSE = 'sso-provider-secret-encryption'

type AuthProviderId = SsoProviderId | 'keycloak'

type OAuthProviderId = 'github' | 'google'
type OidcProviderId = Exclude<AuthProviderId, OAuthProviderId>

export type SsoProviderConfig = {
  name: string
  clientId: string
  clientSecret: string
} & (
  | { id: OAuthProviderId; issuer: null; internalIssuer: null }
  | { id: OidcProviderId; issuer: string; internalIssuer: string | null }
)

export interface ResolvedSsoProvider
  extends Pick<
    SsoProviderSettings,
    'id' | 'name' | 'enabled' | 'source' | 'clientId' | 'issuer' | 'internalIssuer' | 'secretStatus'
  > {
  authId: AuthProviderId
  clientSecret: string | null
}

/**
 * Decrypt a stored client secret. Secrets stay encrypted at rest under a key
 * derived from AUTH_SECRET; after AUTH_SECRET changes, AUTH_SECRET_PREVIOUS
 * still opens the ones sealed before, until `resealSsoSecrets` moves them over.
 */
function openSecret(ciphertext: string): { secret: string | null; withPrevious: boolean } {
  const env = getEnv()
  const current = open(ciphertext, env.AUTH_SECRET, SSO_SECRET_PURPOSE)
  if (current !== null) return { secret: current, withPrevious: false }
  const previous = env.AUTH_SECRET_PREVIOUS
    ? open(ciphertext, env.AUTH_SECRET_PREVIOUS, SSO_SECRET_PURPOSE)
    : null
  return { secret: previous, withPrevious: previous !== null }
}

export function resolveSsoProvider(id: SsoProviderId, row?: SsoProvider | null): ResolvedSsoProvider {
  const env = getEnv()
  const legacyIssuer = env.AUTH_KEYCLOAK_ISSUER?.replace(/\/$/, '') || null
  const fallback = {
    github: { name: 'GitHub', clientId: env.AUTH_GITHUB_ID, clientSecret: env.AUTH_GITHUB_SECRET, issuer: null },
    google: { name: 'Google', clientId: env.AUTH_GOOGLE_ID, clientSecret: env.AUTH_GOOGLE_SECRET, issuer: null },
    oidc: { name: 'Internal SSO', clientId: env.AUTH_KEYCLOAK_ID, clientSecret: env.AUTH_KEYCLOAK_SECRET, issuer: legacyIssuer },
  }
  const defaults = isCustomSsoProviderId(id)
    ? { name: 'Internal SSO', clientId: null, clientSecret: null, issuer: null }
    : fallback[id]

  const clientId = row ? row.clientId : defaults.clientId || null
  const clientSecret = row
    ? row.clientSecretCiphertext ? openSecret(row.clientSecretCiphertext).secret : null
    : defaults.clientSecret || null
  // A saved secret that no key opens is kept, encrypted, and reported, so an
  // admin knows to set AUTH_SECRET_PREVIOUS or re-enter it -- not shown as missing.
  const secretStatus = clientSecret
    ? 'saved'
    : row?.clientSecretCiphertext
      ? 'unreadable'
      : 'none'
  const issuer = row ? row.issuer : defaults.issuer
  const configured = Boolean(clientId && clientSecret && (!isOidcSsoProvider(id) || issuer))
  const legacyKeycloak = id === 'oidc' && (row ? row.legacyKeycloak : configured)
  const internalIssuer = row
    ? row.internalIssuer
    : id === 'oidc' && legacyIssuer
      ? env.AUTH_KEYCLOAK_INTERNAL_ISSUER?.replace(/\/$/, '') || null
      : null

  return {
    id,
    authId: legacyKeycloak ? 'keycloak' : id,
    name: row?.name ?? defaults.name,
    enabled: (row?.enabled ?? true) && configured,
    clientId,
    clientSecret,
    issuer,
    internalIssuer,
    secretStatus,
    source: row ? 'admin' : clientId || clientSecret || issuer ? 'environment' : null,
  }
}

/**
 * Re-encrypt, under the current AUTH_SECRET, every saved client secret that
 * only AUTH_SECRET_PREVIOUS opens. Runs at startup; returns how many moved.
 * Secrets neither key opens are left untouched, never deleted.
 */
export async function resealSsoSecrets(): Promise<number> {
  const env = getEnv()
  if (!env.AUTH_SECRET_PREVIOUS) return 0
  const rows = await db.ssoProvider.findMany({ orderBy: { id: 'asc' } })
  let moved = 0
  for (const row of rows) {
    if (!row.clientSecretCiphertext) continue
    const { secret, withPrevious } = openSecret(row.clientSecretCiphertext)
    if (!secret || !withPrevious) continue
    await db.ssoProvider.update({
      where: { id: row.id },
      data: { clientSecretCiphertext: seal(secret, env.AUTH_SECRET, SSO_SECRET_PURPOSE) },
    })
    moved++
  }
  return moved
}

export async function readSsoProviderSettings(): Promise<ResolvedSsoProvider[]> {
  const rows = await db.ssoProvider.findMany({ orderBy: { id: 'asc' } })
  const defaults = BUILT_IN_SSO_PROVIDER_IDS.map((id) => resolveSsoProvider(id, rows.find((row) => row.id === id)))
  const custom = rows.flatMap((row) => isCustomSsoProviderId(row.id) ? [resolveSsoProvider(row.id, row)] : [])
  return [...defaults, ...custom]
}

export async function getSsoProviders(): Promise<SsoProviderConfig[]> {
  const providers = await readSsoProviderSettings()
  return providers.flatMap((provider): SsoProviderConfig[] => {
    const { enabled, authId: id, name, clientId, clientSecret, issuer, internalIssuer } = provider
    if (!enabled || !clientId || !clientSecret) return []
    const credentials = { name, clientId, clientSecret }
    if (id === 'github' || id === 'google') {
      return [{ id, ...credentials, issuer: null, internalIssuer: null }]
    }
    return issuer ? [{ id, ...credentials, issuer, internalIssuer }] : []
  })
}
