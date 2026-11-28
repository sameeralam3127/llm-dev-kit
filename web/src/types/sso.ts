export const BUILT_IN_SSO_PROVIDER_IDS = ['github', 'google', 'oidc'] as const

export type SsoProviderId = (typeof BUILT_IN_SSO_PROVIDER_IDS)[number] | `oidc-${string}`

const CUSTOM_SSO_PROVIDER_ID = /^oidc-[a-z0-9]+(?:-[a-z0-9]+)*$/

export function isCustomSsoProviderId(id: string): id is `oidc-${string}` {
  return id.length <= 64 && CUSTOM_SSO_PROVIDER_ID.test(id)
}

export function isSsoProviderId(id: string): id is SsoProviderId {
  return BUILT_IN_SSO_PROVIDER_IDS.some((builtIn) => builtIn === id) || isCustomSsoProviderId(id)
}

export function isOidcSsoProvider(id: SsoProviderId): boolean {
  return id === 'oidc' || isCustomSsoProviderId(id)
}

export interface SsoProviderSettings {
  id: SsoProviderId
  name: string
  enabled: boolean
  clientId: string | null
  issuer: string | null
  internalIssuer: string | null
  hasSecret: boolean
  /** `unreadable`: saved, but AUTH_SECRET changed and no key opens it. */
  secretStatus: 'saved' | 'unreadable' | 'none'
  source: 'admin' | 'environment' | null
  callbackPath: string
}
