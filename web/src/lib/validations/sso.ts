import { z } from 'zod'

import { isCustomSsoProviderId, isOidcSsoProvider, isSsoProviderId, type SsoProviderId } from '@/types/sso'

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
