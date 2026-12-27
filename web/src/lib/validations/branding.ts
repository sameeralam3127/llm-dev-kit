import { z } from 'zod'

import {
  type Branding,
  checkAccentContrast,
  isSafeLogoUrl,
  normalizeHexColor,
} from '@/lib/branding'

const nullableTrimmedText = (label: string, max: number) =>
  z
    .union([z.string(), z.null()])
    .optional()
    .transform((value) => {
      if (value === undefined) return undefined
      if (value === null) return null
      const trimmed = value.trim()
      return trimmed || null
    })
    .refine(
      (value) => !value || value.length <= max,
      `${label} must be ${max} characters or fewer`,
    )

export const updateBrandingSchema = z.object({
  appName: nullableTrimmedText('App name', 80),
  tagline: nullableTrimmedText('Tagline', 160),
  assistantName: nullableTrimmedText('Assistant name', 60),
  logoUrl: z
    .union([z.string(), z.null()])
    .optional()
    .transform((value) => {
      if (value === undefined) return undefined
      if (value === null) return null
      const trimmed = value.trim()
      return trimmed || null
    })
    .refine(
      (value) => !value || isSafeLogoUrl(value),
      'Logo URL must be a root-relative path (starting with /) or an http(s) URL',
    ),
  accentColor: z
    .union([z.string(), z.null()])
    .optional()
    .transform((value) => {
      if (value === undefined) return undefined
      if (value === null) return null
      const trimmed = value.trim()
      return trimmed || null
    })
    .superRefine((value, ctx) => {
      if (!value) return
      const check = checkAccentContrast(value)
      if (!check.ok) {
        ctx.addIssue({
          code: 'custom',
          message: `Accent colour ${check.reason}`,
        })
      }
    })
    .transform((value) => {
      if (value === undefined || value === null) return value
      return normalizeHexColor(value)
    }),
})

export type UpdateBrandingInput = Partial<z.infer<typeof updateBrandingSchema>>

export interface BrandingOverridesDTO {
  appName: string | null
  tagline: string | null
  assistantName: string | null
  logoUrl: string | null
  hasUploadedLogo: boolean
  uploadedLogoUrl: string | null
  accentColor: string | null
  updatedAt: string | null
}

export interface BrandingDefaultsDTO {
  appName: string
  tagline: string
  assistantName: string
  logoUrl: string | null
  accentColor: string | null
}

export interface BrandingSettingsDTO {
  effective: Branding
  overrides: BrandingOverridesDTO
  defaults: BrandingDefaultsDTO
}
