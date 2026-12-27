// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'

interface StoredRow {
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

const state = vi.hoisted(() => ({
  row: null as StoredRow | null,
  audit: [] as Array<{ action: string; target?: string; detail?: string | null }>,
  env: {
    APP_NAME: undefined as string | undefined,
    APP_TAGLINE: undefined as string | undefined,
    ASSISTANT_NAME: undefined as string | undefined,
    APP_LOGO_URL: undefined as string | undefined,
    APP_ACCENT_COLOR: undefined as string | undefined,
  },
}))

const dbMock = vi.hoisted(() => {
  const brandingConfig = {
    findUnique: vi.fn(async () => state.row),
    upsert: vi.fn(
      async ({
        create,
        update,
      }: {
        create: Partial<StoredRow>
        update: Partial<StoredRow>
      }) => {
        const base: StoredRow = state.row ?? {
          id: 'default',
          appName: null,
          tagline: null,
          assistantName: null,
          logoUrl: null,
          logoData: null,
          logoMime: null,
          accentColor: null,
          updatedAt: new Date('2026-01-01T00:00:00Z'),
        }
        const patch = state.row ? update : create
        state.row = {
          ...base,
          ...patch,
          id: 'default',
          updatedAt: new Date('2026-01-02T00:00:00Z'),
        }
        return state.row
      },
    ),
    update: vi.fn(async ({ data }: { data: Partial<StoredRow> }) => {
      if (!state.row) throw new Error('missing row')
      state.row = { ...state.row, ...data, updatedAt: new Date('2026-01-03T00:00:00Z') }
      return state.row
    }),
    deleteMany: vi.fn(async () => {
      state.row = null
      return { count: 1 }
    }),
  }
  const auditEvent = {
    create: vi.fn(async ({ data }: { data: { action: string; target?: string; detail?: string | null } }) => {
      state.audit.push(data)
      return data
    }),
  }
  return {
    brandingConfig,
    auditEvent,
    $transaction: vi.fn(async (fn: (tx: { brandingConfig: typeof brandingConfig; auditEvent: typeof auditEvent }) => unknown) =>
      fn({ brandingConfig, auditEvent }),
    ),
  }
})

vi.mock('server-only', () => ({}))
vi.mock('@/lib/auth', () => ({ auth: async () => null }))
vi.mock('@/lib/env', () => ({ getEnv: () => state.env }))
vi.mock('@/lib/db', () => ({ db: dbMock }))

import {
  detectLogoMime,
  getAdminBrandingSettings,
  getBranding,
  readUploadedLogo,
  removeBrandingLogo,
  resetBrandingSettings,
  updateBrandingSettings,
  uploadBrandingLogo,
} from './branding'

const ADMIN = { id: 'admin-1', email: 'admin@example.com' }
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00])
const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0])
const WEBP_BYTES = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50])

beforeEach(() => {
  state.row = null
  state.audit = []
  state.env = {
    APP_NAME: undefined,
    APP_TAGLINE: undefined,
    ASSISTANT_NAME: undefined,
    APP_LOGO_URL: undefined,
    APP_ACCENT_COLOR: undefined,
  }
})

describe('detectLogoMime', () => {
  it('detects PNG, JPEG, and WebP from magic bytes and rejects SVG/text', () => {
    expect(detectLogoMime(PNG_BYTES)).toBe('image/png')
    expect(detectLogoMime(JPEG_BYTES)).toBe('image/jpeg')
    expect(detectLogoMime(WEBP_BYTES)).toBe('image/webp')
    expect(detectLogoMime(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeNull()
  })
})

describe('branding settings service', () => {
  it('falls back to env values when no DB row exists', async () => {
    state.env.APP_NAME = 'Env Corp'
    state.env.APP_ACCENT_COLOR = '#047857'
    const settings = await getAdminBrandingSettings()
    expect(settings.effective.appName).toBe('Env Corp')
    expect(settings.effective.accent?.hex).toBe('#047857')
    expect(settings.overrides.appName).toBeNull()
  })

  it('persists overrides and records an audit event', async () => {
    const updated = await updateBrandingSettings(ADMIN, {
      appName: 'Acme Workspace',
      assistantName: 'Acme Helper',
      accentColor: '#4f46e5',
    })
    expect(updated.effective.appName).toBe('Acme Workspace')
    expect(updated.effective.assistantName).toBe('Acme Helper')
    expect(updated.effective.accent?.hex).toBe('#4f46e5')
    expect(state.audit).toHaveLength(1)
    expect(state.audit[0]?.action).toBe('branding.updated')

    const live = await getBranding()
    expect(live.appName).toBe('Acme Workspace')
  })

  it('uploads, serves, and removes a raster logo', async () => {
    const uploaded = await uploadBrandingLogo(ADMIN, PNG_BYTES)
    expect(uploaded.overrides.hasUploadedLogo).toBe(true)
    expect(uploaded.effective.logoUrl).toMatch(/^\/branding\/logo\?v=/)

    const served = await readUploadedLogo()
    expect(served?.mime).toBe('image/png')
    expect(Array.from(served?.bytes ?? [])).toEqual(Array.from(PNG_BYTES))

    const afterRemove = await removeBrandingLogo(ADMIN)
    expect(afterRemove.overrides.hasUploadedLogo).toBe(false)
    expect(await readUploadedLogo()).toBeNull()
  })

  it('rejects non-image uploads and oversized files', async () => {
    await expect(
      uploadBrandingLogo(ADMIN, new TextEncoder().encode('<svg/>')),
    ).rejects.toThrow(/PNG, JPEG, or WebP/)

    await expect(uploadBrandingLogo(ADMIN, new Uint8Array(256 * 1024 + 1))).rejects.toThrow(/256 KB/)
  })

  it('resets DB overrides back to defaults and records audit', async () => {
    state.env.APP_NAME = 'Default Org'
    await updateBrandingSettings(ADMIN, { appName: 'Override Org' })
    const reset = await resetBrandingSettings(ADMIN)
    expect(reset.overrides.appName).toBeNull()
    expect(reset.effective.appName).toBe('Default Org')
    expect(state.audit.at(-1)?.action).toBe('branding.reset')
  })
})
