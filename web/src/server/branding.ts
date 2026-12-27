import 'server-only'

import { cache } from 'react'

import {
  type Branding,
  BRANDING_LOGO_MAX_BYTES,
  type BrandingLogoMime,
  resolveBranding,
} from '@/lib/branding'
import { db } from '@/lib/db'
import { getEnv } from '@/lib/env'
import type {
  BrandingDefaultsDTO,
  BrandingOverridesDTO,
  BrandingSettingsDTO,
  UpdateBrandingInput,
} from '@/lib/validations/branding'
import { type Actor, recordAudit } from '@/server/audit'
import { badRequest } from '@/server/http'

const SINGLETON_ID = 'default'

interface BrandingRow {
  id: string
  appName: string | null
  tagline: string | null
  assistantName: string | null
  logoUrl: string | null
  logoData: string | null
  logoMime: string | null
  accentColor: string | null
  updatedAt: Date
}

function envDefaults(): BrandingDefaultsDTO {
  const env = getEnv()
  const resolved = resolveBranding(env)
  return {
    appName: resolved.appName,
    tagline: resolved.tagline,
    assistantName: resolved.assistantName,
    logoUrl: resolved.logoUrl,
    accentColor: resolved.accent?.hex ?? null,
  }
}

function uploadedLogoPath(row: BrandingRow | null): string | null {
  if (!row?.logoData || !row.logoMime) return null
  return `/branding/logo?v=${row.updatedAt.getTime()}`
}

function toBranding(row: BrandingRow | null, defaults: BrandingDefaultsDTO): Branding {
  const uploaded = uploadedLogoPath(row)
  return resolveBranding({
    APP_NAME: row?.appName ?? defaults.appName,
    APP_TAGLINE: row?.tagline ?? defaults.tagline,
    ASSISTANT_NAME: row?.assistantName ?? defaults.assistantName,
    APP_LOGO_URL: uploaded ?? row?.logoUrl ?? defaults.logoUrl ?? undefined,
    APP_ACCENT_COLOR: row?.accentColor ?? defaults.accentColor ?? undefined,
  })
}

function toSettingsDTO(row: BrandingRow | null): BrandingSettingsDTO {
  const defaults = envDefaults()
  const uploaded = uploadedLogoPath(row)
  const overrides: BrandingOverridesDTO = {
    appName: row?.appName ?? null,
    tagline: row?.tagline ?? null,
    assistantName: row?.assistantName ?? null,
    logoUrl: row?.logoUrl ?? null,
    hasUploadedLogo: Boolean(uploaded),
    uploadedLogoUrl: uploaded,
    accentColor: row?.accentColor ?? null,
    updatedAt: row?.updatedAt.toISOString() ?? null,
  }
  return {
    effective: toBranding(row, defaults),
    overrides,
    defaults,
  }
}

async function readRowSafe(): Promise<BrandingRow | null> {
  try {
    return await db.brandingConfig.findUnique({ where: { id: SINGLETON_ID } })
  } catch {
    // Before migrations run (or during static fallback), stay on env defaults.
    return null
  }
}

/**
 * Reads effective instance branding: DB overrides from `/admin/branding` take
 * precedence over env vars, which take precedence over built-in defaults.
 * Cached per request via `React.cache()`.
 */
export const getBranding = cache(async (): Promise<Branding> => {
  const defaults = envDefaults()
  const row = await readRowSafe()
  return toBranding(row, defaults)
})

export async function getAdminBrandingSettings(): Promise<BrandingSettingsDTO> {
  const row = await db.brandingConfig.findUnique({ where: { id: SINGLETON_ID } })
  return toSettingsDTO(row)
}

export async function updateBrandingSettings(
  actor: Actor,
  input: UpdateBrandingInput,
): Promise<BrandingSettingsDTO> {
  const patch: {
    appName?: string | null
    tagline?: string | null
    assistantName?: string | null
    logoUrl?: string | null
    accentColor?: string | null
  } = {}

  if (input.appName !== undefined) patch.appName = input.appName
  if (input.tagline !== undefined) patch.tagline = input.tagline
  if (input.assistantName !== undefined) patch.assistantName = input.assistantName
  if (input.logoUrl !== undefined) patch.logoUrl = input.logoUrl
  if (input.accentColor !== undefined) patch.accentColor = input.accentColor

  const updated = await db.$transaction(async (tx) => {
    const row = await tx.brandingConfig.upsert({
      where: { id: SINGLETON_ID },
      create: { id: SINGLETON_ID, ...patch },
      update: patch,
    })
    await recordAudit(
      actor,
      {
        action: 'branding.updated',
        target: 'branding:default',
        detail: { fields: Object.keys(patch) },
      },
      tx,
    )
    return row
  })

  return toSettingsDTO(updated)
}

/** Detects PNG, JPEG, or WebP from magic bytes (never trusts the client Content-Type). */
export function detectLogoMime(bytes: Uint8Array): BrandingLogoMime | null {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png'
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg'
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp'
  }
  return null
}

export async function uploadBrandingLogo(
  actor: Actor,
  bytes: Uint8Array,
): Promise<BrandingSettingsDTO> {
  if (bytes.byteLength === 0) {
    throw badRequest('Choose an image file to upload')
  }
  if (bytes.byteLength > BRANDING_LOGO_MAX_BYTES) {
    throw badRequest('Logo must be 256 KB or smaller')
  }
  const mime = detectLogoMime(bytes)
  if (!mime) {
    throw badRequest('Logo must be a valid PNG, JPEG, or WebP image')
  }
  const base64 = Buffer.from(bytes).toString('base64')

  const updated = await db.$transaction(async (tx) => {
    const row = await tx.brandingConfig.upsert({
      where: { id: SINGLETON_ID },
      create: { id: SINGLETON_ID, logoData: base64, logoMime: mime },
      update: { logoData: base64, logoMime: mime },
    })
    await recordAudit(
      actor,
      {
        action: 'branding.updated',
        target: 'branding:default',
        detail: { fields: ['logo'], mime, bytes: bytes.byteLength },
      },
      tx,
    )
    return row
  })

  return toSettingsDTO(updated)
}

export async function removeBrandingLogo(actor: Actor): Promise<BrandingSettingsDTO> {
  const updated = await db.$transaction(async (tx) => {
    const existing = await tx.brandingConfig.findUnique({ where: { id: SINGLETON_ID } })
    if (!existing) return null
    const row = await tx.brandingConfig.update({
      where: { id: SINGLETON_ID },
      data: { logoData: null, logoMime: null },
    })
    await recordAudit(
      actor,
      {
        action: 'branding.updated',
        target: 'branding:default',
        detail: { fields: ['logoRemoved'] },
      },
      tx,
    )
    return row
  })
  return toSettingsDTO(updated)
}

export async function resetBrandingSettings(actor: Actor): Promise<BrandingSettingsDTO> {
  await db.$transaction(async (tx) => {
    await tx.brandingConfig.deleteMany({ where: { id: SINGLETON_ID } })
    await recordAudit(
      actor,
      {
        action: 'branding.reset',
        target: 'branding:default',
      },
      tx,
    )
  })
  return toSettingsDTO(null)
}

export async function readUploadedLogo(): Promise<{ bytes: Uint8Array; mime: string } | null> {
  const row = await readRowSafe()
  if (!row?.logoData || !row.logoMime) return null
  const bytes = Buffer.from(row.logoData, 'base64')
  const detected = detectLogoMime(bytes)
  if (!detected) return null
  return { bytes, mime: detected }
}
