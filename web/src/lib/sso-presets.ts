/**
 * Presets for well-known OpenID Connect providers. Each one turns a single
 * value the admin knows (a tenant ID, a domain, a URL) into the provider's
 * issuer, so adding Microsoft Entra ID, Okta, GitLab or Auth0 only needs that
 * value plus a client ID and secret. The result is an ordinary custom OIDC
 * provider (`oidc-<slug>`): the derived issuer is checked by the same rules as
 * one typed by hand (updateSsoProviderSchema), and sign-in, account IDs and
 * the refusal to link accounts by email are unchanged.
 */

export const SSO_PRESET_IDS = ['entra', 'okta', 'gitlab', 'auth0'] as const

export type SsoPresetId = (typeof SSO_PRESET_IDS)[number]

export interface SsoPreset {
  id: SsoPresetId
  /** Shown in the provider-type picker. */
  label: string
  /** Suggested display name for the sign-in button. */
  name: string
  /** Suggested provider ID, without the `oidc-` prefix. */
  slug: string
  field: {
    label: string
    placeholder: string
    hint: string
    /** Pre-filled value, when most admins will want it. */
    defaultValue?: string
  }
  /** Message shown when `issuer()` cannot use the value. */
  invalid: string
  /** The issuer for `value`, or `undefined` when the value is not usable. */
  issuer: (value: string) => string | undefined
}

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const HOST_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/

/** A bare DNS name such as `company.okta.com`; `https://` and a trailing `/` are tolerated. */
function domain(value: string): string | undefined {
  const host = value.trim().toLowerCase().replace(/^https:\/\//, '').replace(/\/$/, '')
  const labels = host.split('.')
  if (host.length > 253 || labels.length < 2 || !labels.every((label) => HOST_LABEL.test(label))) {
    return undefined
  }
  return host
}

/** An HTTP(S) base URL, `https://` assumed; no credentials, query or fragment. */
function baseUrl(value: string): string | undefined {
  const raw = value.trim()
  if (!raw) return undefined
  let url: URL
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`)
  } catch {
    return undefined
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || /[?#]/.test(raw)) {
    return undefined
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`
}

export const SSO_PRESETS: readonly SsoPreset[] = [
  {
    id: 'entra',
    label: 'Microsoft Entra ID',
    name: 'Microsoft',
    slug: 'entra',
    field: {
      label: 'Directory (tenant) ID',
      placeholder: '00000000-0000-0000-0000-000000000000',
      hint: 'The GUID on the app registration’s Overview page. A domain name or “common” will not work.',
    },
    invalid: 'Enter the directory (tenant) ID, a GUID such as 00000000-0000-0000-0000-000000000000',
    // Entra's v2.0 discovery document names the issuer with the tenant GUID;
    // anything else (a domain, "common", "organizations") fails the check
    // that the discovered issuer matches.
    issuer: (value) => {
      const tenant = value.trim()
      return GUID.test(tenant) ? `https://login.microsoftonline.com/${tenant.toLowerCase()}/v2.0` : undefined
    },
  },
  {
    id: 'okta',
    label: 'Okta',
    name: 'Okta',
    slug: 'okta',
    field: {
      label: 'Okta domain',
      placeholder: 'company.okta.com',
      hint: 'Uses the org authorization server. For a custom authorization server, choose Custom and enter its issuer.',
    },
    invalid: 'Enter your Okta domain, such as company.okta.com',
    issuer: (value) => {
      const host = domain(value)
      return host ? `https://${host}` : undefined
    },
  },
  {
    id: 'gitlab',
    label: 'GitLab',
    name: 'GitLab',
    slug: 'gitlab',
    field: {
      label: 'GitLab URL',
      placeholder: 'https://gitlab.example.com',
      hint: 'gitlab.com, or the address of your self-managed GitLab.',
      defaultValue: 'https://gitlab.com',
    },
    invalid: 'Enter the GitLab address, such as https://gitlab.com',
    issuer: baseUrl,
  },
  {
    id: 'auth0',
    label: 'Auth0',
    name: 'Auth0',
    slug: 'auth0',
    field: {
      label: 'Auth0 domain',
      placeholder: 'company.us.auth0.com',
      hint: 'The application’s domain, or your custom domain.',
    },
    invalid: 'Enter your Auth0 domain, such as company.us.auth0.com',
    // Auth0 writes its issuer with a trailing slash, and the discovered
    // issuer must match exactly.
    issuer: (value) => {
      const host = domain(value)
      return host ? `https://${host}/` : undefined
    },
  },
]

export function getSsoPreset(id: string): SsoPreset | undefined {
  return SSO_PRESETS.find((preset) => preset.id === id)
}
