/**
 * Instance branding: app name, tagline, assistant name, logo URL, and an
 * optional accent colour validated against both light and dark themes.
 *
 * Pure and isomorphic (no Node imports) so Edge middleware, Server Components,
 * and Client Components can all share the same rules.
 */

export interface ThemeAccentTokens {
  /** Space-separated HSL triplet for Tailwind's `hsl(var(--primary))`. */
  primary: string
  /** Space-separated HSL triplet for Tailwind's `hsl(var(--primary-foreground))`. */
  primaryForeground: string
  /** Hex colour corresponding to `primary`. */
  primaryHex: string
  /** Hex colour corresponding to `primaryForeground`. */
  primaryForegroundHex: string
}

export interface AccentTheme {
  /** Normalized `#rrggbb` input colour. */
  hex: string
  light: ThemeAccentTokens
  dark: ThemeAccentTokens
}

export interface Branding {
  appName: string
  tagline: string
  assistantName: string
  logoUrl: string | null
  accent: AccentTheme | null
}

export interface BrandingEnvInput {
  APP_NAME?: string | undefined
  APP_TAGLINE?: string | undefined
  ASSISTANT_NAME?: string | undefined
  APP_LOGO_URL?: string | undefined
  APP_ACCENT_COLOR?: string | undefined
}

export const DEFAULT_BRANDING: Branding = {
  appName: 'LLM Dev Kit',
  tagline: 'Your private, local-first AI workspace',
  assistantName: 'Assistant',
  logoUrl: null,
  accent: null,
}

/** Curated accessible accent presets, all passing light (>= 4.5:1) and dark (>= 3.0:1 raw, lifted to >= 4.5:1). */
export const ACCENT_PRESETS = [
  { label: 'Default blue', hex: '#2561ef' },
  { label: 'Indigo', hex: '#4f46e5' },
  { label: 'Violet', hex: '#7c3aed' },
  { label: 'Emerald', hex: '#047857' },
  { label: 'Teal', hex: '#0f766e' },
  { label: 'Rose', hex: '#e11d48' },
  { label: 'Amber', hex: '#b45309' },
] as const

export const BRANDING_LOGO_MAX_BYTES = 256 * 1024
export const BRANDING_LOGO_ALLOWED_MIMES = [
  'image/png',
  'image/jpeg',
  'image/webp',
] as const
export type BrandingLogoMime = (typeof BRANDING_LOGO_ALLOWED_MIMES)[number]

/**
 * Theme surface anchors matching `src/app/globals.css`:
 * - light `--background: 220 20% 99%` -> `#fcfcfd`
 * - dark `--background: 224 20% 6%` -> `#0c0e12`
 * - dark `--card: 224 18% 9%` -> `#13151b`
 * - dark `--primary-foreground: 224 28% 10%` -> `#121621`
 */
export const THEME_SURFACES = {
  lightBackground: '#fcfcfd',
  darkBackground: '#0c0e12',
  darkCard: '#13151b',
  whiteInk: '#ffffff',
  darkInk: '#121621',
} as const

/** WCAG AA normal-text contrast on light surfaces. */
export const MIN_LIGHT_ACCENT_CONTRAST = 4.5
/**
 * WCAG AA non-text / large-text contrast on the dark background for the raw
 * input colour. No single luminance can reach 4.5:1 against both `#fcfcfd` and
 * `#0c0e12` simultaneously (the theoretical optimum is 4.34:1), so dark mode
 * lifts the colour's lightness to hit 4.5:1 against both dark surfaces.
 */
export const MIN_DARK_ACCENT_CONTRAST = 3.0
/** Target WCAG AA contrast for the derived dark-mode primary token. */
export const MIN_DERIVED_DARK_CONTRAST = 4.5

const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/

type Rgb = [number, number, number]
type Hsl = [number, number, number]

export function normalizeHexColor(raw: string): string | null {
  const trimmed = raw.trim()
  if (!HEX_COLOR_RE.test(trimmed)) return null
  const body = trimmed.slice(1).toLowerCase()
  if (body.length === 3) {
    return `#${body[0]}${body[0]}${body[1]}${body[1]}${body[2]}${body[2]}`
  }
  return `#${body}`
}

function hexToRgb(hex: string): Rgb {
  return [
    parseInt(hex.slice(1, 3), 16),
    parseInt(hex.slice(3, 5), 16),
    parseInt(hex.slice(5, 7), 16),
  ]
}

function rgbToHex([r, g, b]: Rgb): string {
  return `#${[r, g, b].map((c) => Math.round(c).toString(16).padStart(2, '0')).join('')}`
}

function rgbToHsl([r, g, b]: Rgb): Hsl {
  const rn = r / 255
  const gn = g / 255
  const bn = b / 255
  const max = Math.max(rn, gn, bn)
  const min = Math.min(rn, gn, bn)
  const delta = max - min
  const l = (max + min) / 2
  if (delta === 0) return [0, 0, l * 100]

  const s = delta / (1 - Math.abs(2 * l - 1))
  let h = 0
  if (max === rn) h = ((gn - bn) / delta) % 6
  else if (max === gn) h = (bn - rn) / delta + 2
  else h = (rn - gn) / delta + 4

  h *= 60
  if (h < 0) h += 360
  return [h, s * 100, l * 100]
}

function hslToRgb([h, s, l]: Hsl): Rgb {
  const sn = s / 100
  const ln = l / 100
  const c = (1 - Math.abs(2 * ln - 1)) * sn
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1))
  const m = ln - c / 2
  let rn = 0
  let gn = 0
  let bn = 0
  if (h < 60) [rn, gn, bn] = [c, x, 0]
  else if (h < 120) [rn, gn, bn] = [x, c, 0]
  else if (h < 180) [rn, gn, bn] = [0, c, x]
  else if (h < 240) [rn, gn, bn] = [0, x, c]
  else if (h < 300) [rn, gn, bn] = [x, 0, c]
  else [rn, gn, bn] = [c, 0, x]
  return [
    Math.round((rn + m) * 255),
    Math.round((gn + m) * 255),
    Math.round((bn + m) * 255),
  ]
}

function formatHslTriplet([h, s, l]: Hsl): string {
  return `${Math.round(h)} ${Math.round(s)}% ${Math.round(l)}%`
}

/** WCAG 2.1 relative luminance for a normalized `#rrggbb` colour. */
export function relativeLuminance(hex: string): number {
  const normalized = normalizeHexColor(hex)
  if (!normalized) throw new Error(`Invalid hex colour: ${hex}`)
  const [r, g, b] = hexToRgb(normalized).map((channel) => {
    const c = channel / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }) as [number, number, number]
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** WCAG 2.1 contrast ratio between two `#rrggbb` (or `#rgb`) colours. */
export function contrastRatio(hexA: string, hexB: string): number {
  const la = relativeLuminance(hexA)
  const lb = relativeLuminance(hexB)
  const lighter = Math.max(la, lb)
  const darker = Math.min(la, lb)
  return (lighter + 0.05) / (darker + 0.05)
}

export interface AccentContrastCheck {
  ok: boolean
  hex: string | null
  lightContrast: number
  darkContrast: number
  reason?: string
}

/**
 * Checks whether a custom accent hex colour keeps readable contrast against
 * both the light and dark theme canvases.
 */
export function checkAccentContrast(raw: string): AccentContrastCheck {
  const hex = normalizeHexColor(raw)
  if (!hex) {
    return {
      ok: false,
      hex: null,
      lightContrast: 0,
      darkContrast: 0,
      reason: 'must be a hex colour such as #2561ef or #047857',
    }
  }

  const lightContrast = contrastRatio(hex, THEME_SURFACES.lightBackground)
  const darkContrast = contrastRatio(hex, THEME_SURFACES.darkBackground)

  if (lightContrast < MIN_LIGHT_ACCENT_CONTRAST) {
    return {
      ok: false,
      hex,
      lightContrast,
      darkContrast,
      reason: `contrast against the light theme is ${lightContrast.toFixed(2)}:1 (minimum ${MIN_LIGHT_ACCENT_CONTRAST}:1)`,
    }
  }

  if (darkContrast < MIN_DARK_ACCENT_CONTRAST) {
    return {
      ok: false,
      hex,
      lightContrast,
      darkContrast,
      reason: `contrast against the dark theme is ${darkContrast.toFixed(2)}:1 (minimum ${MIN_DARK_ACCENT_CONTRAST}:1)`,
    }
  }

  return { ok: true, hex, lightContrast, darkContrast }
}

function pickInk(backgroundHex: string): { hex: string; triplet: string } {
  const whiteContrast = contrastRatio(backgroundHex, THEME_SURFACES.whiteInk)
  const darkContrast = contrastRatio(backgroundHex, THEME_SURFACES.darkInk)
  if (whiteContrast >= darkContrast) {
    return { hex: THEME_SURFACES.whiteInk, triplet: '0 0% 100%' }
  }
  return { hex: THEME_SURFACES.darkInk, triplet: '224 28% 10%' }
}

function liftForDarkTheme(baseHsl: Hsl): { hsl: Hsl; hex: string } {
  const [h, s, startL] = baseHsl
  let best: { hsl: Hsl; hex: string } = { hsl: baseHsl, hex: rgbToHex(hslToRgb(baseHsl)) }

  for (let l = Math.ceil(startL); l <= 95; l += 1) {
    const candidateHsl: Hsl = [h, s, l]
    const candidateHex = rgbToHex(hslToRgb(candidateHsl))
    best = { hsl: candidateHsl, hex: candidateHex }
    const bgOk = contrastRatio(candidateHex, THEME_SURFACES.darkBackground) >= MIN_DERIVED_DARK_CONTRAST
    const cardOk = contrastRatio(candidateHex, THEME_SURFACES.darkCard) >= MIN_DERIVED_DARK_CONTRAST
    const inkOk = contrastRatio(candidateHex, pickInk(candidateHex).hex) >= MIN_DERIVED_DARK_CONTRAST
    if (bgOk && cardOk && inkOk) return best
  }

  return best
}

/**
 * Validates and derives theme-specific primary tokens for light and dark mode.
 * Returns `null` if the colour is invalid or fails WCAG contrast checks.
 */
export function resolveAccentTheme(raw: string): AccentTheme | null {
  const check = checkAccentContrast(raw)
  if (!check.ok || !check.hex) return null

  const lightHsl = rgbToHsl(hexToRgb(check.hex))
  const lightInk = pickInk(check.hex)

  const darkDerived = liftForDarkTheme(lightHsl)
  const darkInk = pickInk(darkDerived.hex)

  return {
    hex: check.hex,
    light: {
      primary: formatHslTriplet(lightHsl),
      primaryForeground: lightInk.triplet,
      primaryHex: check.hex,
      primaryForegroundHex: lightInk.hex,
    },
    dark: {
      primary: formatHslTriplet(darkDerived.hsl),
      primaryForeground: darkInk.triplet,
      primaryHex: darkDerived.hex,
      primaryForegroundHex: darkInk.hex,
    },
  }
}

/**
 * CSS override block injected into `<head>` only when `APP_ACCENT_COLOR` is set.
 * Uses plain tokens generated exclusively from validated integers, never raw user input.
 */
export function brandingAccentStyle(accent: AccentTheme | null): string | null {
  if (!accent) return null
  return [
    `:root{--primary:${accent.light.primary};--primary-foreground:${accent.light.primaryForeground};--ring:${accent.light.primary};--chart-1:${accent.light.primary};--brand-gradient-end:${accent.light.primary};}`,
    `.dark{--primary:${accent.dark.primary};--primary-foreground:${accent.dark.primaryForeground};--ring:${accent.dark.primary};--chart-1:${accent.dark.primary};--brand-gradient-end:${accent.dark.primary};}`,
  ].join('')
}

/**
 * Accepts a root-relative path (not protocol-relative `//...`) or an http(s) URL.
 * Rejects `javascript:`, `data:`, and other non-image/active schemes.
 */
export function isSafeLogoUrl(raw: string): boolean {
  return sanitizeLogoUrl(raw) !== null
}

/**
 * Reconstructs a safe logo URL from a root-relative path or http(s) URL,
 * returning `null` for protocol-relative URLs, control chars, or unsafe schemes.
 */
export function sanitizeLogoUrl(raw: string): string | null {
  const value = raw.trim()
  if (!value || /[\s\u0000-\u001f]/.test(value)) return null
  if (value.startsWith('/')) {
    if (value.startsWith('//')) return null
    try {
      const parsed = new URL(value, 'https://example.invalid')
      if (parsed.origin !== 'https://example.invalid') return null
      return `${parsed.pathname}${parsed.search}${parsed.hash}`
    } catch {
      return null
    }
  }
  try {
    const parsed = new URL(value)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.href : null
  } catch {
    return null
  }
}

/** Origin to allow in CSP `img-src` when `APP_LOGO_URL` points at an external host. */
export function logoOriginFromUrl(raw: string | null | undefined): string | null {
  if (!raw) return null
  const value = raw.trim()
  if (!isSafeLogoUrl(value) || value.startsWith('/')) return null
  try {
    return new URL(value).origin
  } catch {
    return null
  }
}

/** Maps raw environment values into a normalized `Branding` object. */
export function resolveBranding(input: BrandingEnvInput): Branding {
  const appName = input.APP_NAME?.trim() || DEFAULT_BRANDING.appName
  const tagline = input.APP_TAGLINE?.trim() || DEFAULT_BRANDING.tagline
  const assistantName = input.ASSISTANT_NAME?.trim() || DEFAULT_BRANDING.assistantName
  const rawLogo = input.APP_LOGO_URL?.trim() || ''
  const logoUrl = rawLogo && isSafeLogoUrl(rawLogo) ? rawLogo : null
  const rawAccent = input.APP_ACCENT_COLOR?.trim() || ''
  const accent = rawAccent ? resolveAccentTheme(rawAccent) : null

  return { appName, tagline, assistantName, logoUrl, accent }
}

/** Same geometry as `src/app/icon.svg`, parameterized only on the spark fill. */
export function buildBrandIconSvg(sparkHex: string | null | undefined): string {
  const fill = (sparkHex && normalizeHexColor(sparkHex)) || '#5b7cff'
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none"><style>svg{color:#0f1217}@media (prefers-color-scheme:dark){svg{color:#fff}}</style><path d="M6.6 1.35H2V22.65H6.6M17.4 1.35H22V22.65H17.4" stroke="currentColor" stroke-width="2.7" stroke-linecap="round" stroke-linejoin="round"/><path d="M12 5.2C12.8 10.2 13.8 11.2 18.8 12C13.8 12.8 12.8 13.8 12 18.8C11.2 13.8 10.2 12.8 5.2 12C10.2 11.2 11.2 10.2 12 5.2Z" fill="${fill}"/></svg>`
}
