import 'server-only'

import { Prisma } from '@prisma/client'

import { db } from '@/lib/db'
import { getEnv } from '@/lib/env'
import type { UpdateSsoProviderInput } from '@/lib/validations/sso'
import { recordAudit, type Actor } from '@/server/audit'
import { ApiError, badRequest } from '@/server/http'
import { seal } from '@/server/identity/secret-box'
import {
  readSsoProviderSettings,
  resolveSsoProvider,
  SSO_SECRET_PURPOSE,
} from '@/server/identity/sso-providers'
import { toSsoProviderSettingsDTO } from '@/server/mappers'
import { isCustomSsoProviderId, isOidcSsoProvider, type SsoProviderSettings } from '@/types/sso'

export async function getAdminSsoProviders(): Promise<SsoProviderSettings[]> {
  return (await readSsoProviderSettings()).map(toSsoProviderSettingsDTO)
}

export async function updateSsoProvider(
  actor: Actor,
  input: UpdateSsoProviderInput,
): Promise<SsoProviderSettings> {
  const { id, enabled } = input
  try {
    return await db.$transaction(async (tx) => {
      const row = await tx.ssoProvider.findUnique({ where: { id } })
      if (input.create && row) {
        throw new ApiError('conflict', 'An SSO provider with this ID already exists')
      }
      if (isCustomSsoProviderId(id) && !row && !input.name) {
        throw badRequest('Enter a name for the SSO provider')
      }
      const current = resolveSsoProvider(id, row)
      const requestedIssuer = input.issuer ?? current.issuer
      const legacyKeycloak =
        current.authId === 'keycloak' && requestedIssuer?.replace(/\/$/, '') === current.issuer
      const issuer = legacyKeycloak ? current.issuer : requestedIssuer
      const issuerChanged = issuer !== current.issuer
      const internalIssuer = input.internalIssuer === undefined
        ? issuerChanged ? null : current.internalIssuer
        : input.internalIssuer?.replace(/\/$/, '') ?? null
      const endpointChanged = issuerChanged || internalIssuer !== current.internalIssuer
      if (endpointChanged && current.clientSecret && input.clientSecret === undefined) {
        throw badRequest('Enter the client secret again when changing an issuer URL')
      }

      const clientId = input.clientId ?? current.clientId
      const clientSecret = input.clientSecret ?? current.clientSecret
      const oidc = isOidcSsoProvider(id)
      if (enabled && (!clientId || !clientSecret || (oidc && !issuer))) {
        throw badRequest(
          oidc
            ? 'Enter an issuer URL, client ID, and client secret before enabling internal SSO'
            : 'Enter a client ID and client secret before enabling the provider',
        )
      }

      const existingCiphertext = endpointChanged ? null : row?.clientSecretCiphertext ?? null
      const secretToEncrypt = input.clientSecret ?? (row ? null : clientSecret)
      const clientSecretCiphertext = secretToEncrypt
        ? seal(secretToEncrypt, getEnv().AUTH_SECRET, SSO_SECRET_PURPOSE)
        : existingCiphertext
      const settings = {
        name: input.name ?? row?.name ?? null,
        enabled,
        clientId,
        clientSecretCiphertext,
        issuer,
        internalIssuer,
        legacyKeycloak,
      }
      const updated = await tx.ssoProvider.upsert({
        where: { id },
        create: { id, ...settings },
        update: settings,
      })
      await recordAudit(actor, { action: 'sso.provider_updated', target: `sso:${id}`, detail: { enabled } }, tx)
      return toSsoProviderSettingsDTO(resolveSsoProvider(id, updated))
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable })
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && ['P2002', 'P2034'].includes(error.code)) {
      throw new ApiError('conflict', 'The provider changed during this save. Refresh and try again.')
    }
    throw error
  }
}
