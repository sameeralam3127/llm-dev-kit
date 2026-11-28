import { z } from 'zod'

import { isCustomSsoProviderId, isOidcSsoProvider, isSsoProviderId, type SsoProviderId } from '@/types/sso'

/**
 * Whether `hostname` cannot be on the public internet: loopback, a private
 * (RFC 1918) or link-local address, a single-label name such as a Compose
 * service (`keycloak`), or a reserved private suffix.
 */
export function isNonPublicHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (host === 'localhost' || host === '::1' || !host.includes('.') && !host.includes(':')) return true
  if (/\.(local|internal|lan|home\.arpa)$/.test(host)) return true
  const octets = host.split('.').map(Number)
  if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return false
  }
  const [a, b] = octets as [number, number, number, number]
  return (
    a === 127 ||
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254)
  )
}

const issuerSchema = z
  .string()
  .trim()
  .max(2048)
  .refine((value) => {
    try {
      const url = new URL(value)
      return (
        /^https?:\/\/[^/]/i.test(value) &&
        !url.username &&
        !url.password &&
        !/[\\?#\t\n\r]/.test(value)
      )
    } catch {
      return false
    }
  }, 'Enter an HTTP or HTTPS issuer URL without credentials, a query, or a fragment')
  // Sign-in tokens, and the client secret on the token request, travel to the
  // issuer. Plain HTTP is only acceptable where that traffic never crosses the
  // public internet: the bundled Keycloak, a Compose service, a private network.
  .refine((value) => {
    try {
      const url = new URL(value)
      return url.protocol === 'https:' || isNonPublicHost(url.hostname)
    } catch {
      return true // reported by the check above
    }
  }, 'Use an HTTPS issuer URL. Plain HTTP is allowed only for localhost or a private-network host')

export const updateSsoProviderSchema = z
  .strictObject({
    id: z.custom<SsoProviderId>((id) => typeof id === 'string' && isSsoProviderId(id), 'Unknown SSO provider'),
    name: z.string().trim().min(1).max(80).optional(),
    enabled: z.boolean(),
    clientId: z.string().trim().min(1).max(512).optional(),
    clientSecret: z
      .string()
      .max(4096)
      .refine((value) => value.trim().length > 0, 'Enter a client secret')
      .optional(),
    issuer: issuerSchema.optional(),
    internalIssuer: issuerSchema.nullable().optional(),
    create: z.literal(true).optional(),
  })
  .refine(({ id, issuer }) => isOidcSsoProvider(id) || issuer === undefined, {
    path: ['issuer'],
    message: 'Only internal SSO accepts an issuer URL',
  })
  .refine(({ id, internalIssuer }) => isOidcSsoProvider(id) || internalIssuer === undefined, {
    path: ['internalIssuer'],
    message: 'Only internal SSO accepts an internal issuer URL',
  })
  .refine(({ id, create }) => create === undefined || isCustomSsoProviderId(id), {
    path: ['create'],
    message: 'Only custom SSO providers can be created',
  })

export type UpdateSsoProviderInput = z.infer<typeof updateSsoProviderSchema>
