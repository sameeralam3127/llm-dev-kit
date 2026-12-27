import { describe, expect, it } from 'vitest'

import {
  DEFAULT_BRANDING,
  MIN_DARK_ACCENT_CONTRAST,
  MIN_DERIVED_DARK_CONTRAST,
  MIN_LIGHT_ACCENT_CONTRAST,
  THEME_SURFACES,
  brandingAccentStyle,
  buildBrandIconSvg,
  checkAccentContrast,
  contrastRatio,
  isSafeLogoUrl,
  logoOriginFromUrl,
  normalizeHexColor,
  resolveAccentTheme,
  resolveBranding,
} from './branding'

describe('normalizeHexColor', () => {
  it('expands 3-digit hex and lowercases 6-digit hex', () => {
    expect(normalizeHexColor('#ABC')).toBe('#aabbcc')
    expect(normalizeHexColor('  #2561EF ')).toBe('#2561ef')
  })

  it('rejects non-hex strings', () => {
    for (const bad of ['', 'blue', '#12', '#12345', '#12345678', 'rgb(0,0,0)', '#ggg']) {
      expect(normalizeHexColor(bad), bad).toBeNull()
    }
  })
})

describe('checkAccentContrast', () => {
  it('accepts accessible brand accents against both light and dark themes', () => {
    for (const hex of ['#2561ef', '#4f46e5', '#047857', '#0f766e', '#7c3aed', '#dc2626', '#15803d', '#c2410c']) {
      const result = checkAccentContrast(hex)
      expect(result.ok, `${hex}: ${result.reason ?? ''}`).toBe(true)
      expect(result.lightContrast).toBeGreaterThanOrEqual(MIN_LIGHT_ACCENT_CONTRAST)
      expect(result.darkContrast).toBeGreaterThanOrEqual(MIN_DARK_ACCENT_CONTRAST)
    }
  })

  it('rejects colours too bright for the light theme', () => {
    for (const hex of ['#fde047', '#eeeeee', '#ffffff', '#059669', '#d97706', '#0284c7']) {
      const result = checkAccentContrast(hex)
      expect(result.ok, hex).toBe(false)
      expect(result.reason).toMatch(/light theme/)
    }
  })

  it('rejects colours too dark for the dark theme', () => {
    for (const hex of ['#000000', '#111827', '#1e293b', '#1e40af', '#1d4ed8']) {
      const result = checkAccentContrast(hex)
      expect(result.ok, hex).toBe(false)
      expect(result.reason).toMatch(/dark theme/)
    }
  })

  it('rejects malformed hex values', () => {
    const result = checkAccentContrast('not-a-color')
    expect(result.ok).toBe(false)
    expect(result.hex).toBeNull()
    expect(result.reason).toMatch(/hex colour/)
  })
})

describe('resolveAccentTheme', () => {
  it('derives WCAG AA primary and foreground tokens for both light and dark themes', () => {
    for (const hex of ['#2561ef', '#4f46e5', '#047857', '#7c3aed', '#dc2626', '#c2410c']) {
      const theme = resolveAccentTheme(hex)
      expect(theme, hex).not.toBeNull()
      if (!theme) continue

      expect(contrastRatio(theme.light.primaryHex, THEME_SURFACES.lightBackground)).toBeGreaterThanOrEqual(
        MIN_LIGHT_ACCENT_CONTRAST,
      )
      expect(contrastRatio(theme.light.primaryHex, theme.light.primaryForegroundHex)).toBeGreaterThanOrEqual(4.5)

      expect(contrastRatio(theme.dark.primaryHex, THEME_SURFACES.darkBackground)).toBeGreaterThanOrEqual(
        MIN_DERIVED_DARK_CONTRAST,
      )
      expect(contrastRatio(theme.dark.primaryHex, THEME_SURFACES.darkCard)).toBeGreaterThanOrEqual(
        MIN_DERIVED_DARK_CONTRAST,
      )
      expect(contrastRatio(theme.dark.primaryHex, theme.dark.primaryForegroundHex)).toBeGreaterThanOrEqual(4.5)
    }
  })

  it('returns null for inaccessible colours', () => {
    expect(resolveAccentTheme('#fde047')).toBeNull()
    expect(resolveAccentTheme('#0a0a0a')).toBeNull()
  })

  it('formats CSS variable overrides for both themes', () => {
    const style = brandingAccentStyle(resolveAccentTheme('#047857'))
    expect(style).toContain(':root{--primary:')
    expect(style).toContain('.dark{--primary:')
    expect(style).toContain('--brand-gradient-end:')
    expect(brandingAccentStyle(null)).toBeNull()
  })
})

describe('logo URL helpers', () => {
  it('accepts root-relative paths and http(s) URLs', () => {
    expect(isSafeLogoUrl('/brand/acme.svg')).toBe(true)
    expect(isSafeLogoUrl('https://cdn.example.com/logo.png')).toBe(true)
    expect(isSafeLogoUrl('http://localhost:8080/logo.png')).toBe(true)
  })

  it('rejects protocol-relative and active schemes', () => {
    for (const bad of ['', '//evil.example/logo.png', 'javascript:alert(1)', 'data:image/svg+xml,<svg/>', 'ftp://example.com/a.png', '/a b.png']) {
      expect(isSafeLogoUrl(bad), bad).toBe(false)
    }
  })

  it('extracts only http(s) origins for CSP img-src', () => {
    expect(logoOriginFromUrl('https://cdn.example.com/path/logo.png')).toBe('https://cdn.example.com')
    expect(logoOriginFromUrl('/brand/acme.svg')).toBeNull()
    expect(logoOriginFromUrl('javascript:alert(1)')).toBeNull()
    expect(logoOriginFromUrl(undefined)).toBeNull()
  })
})

describe('resolveBranding', () => {
  it('returns today’s defaults when env vars are unset or blank', () => {
    expect(resolveBranding({})).toEqual(DEFAULT_BRANDING)
    expect(
      resolveBranding({
        APP_NAME: '   ',
        APP_TAGLINE: '',
        ASSISTANT_NAME: '  ',
        APP_LOGO_URL: '',
        APP_ACCENT_COLOR: '',
      }),
    ).toEqual(DEFAULT_BRANDING)
  })

  it('applies custom branding values when valid', () => {
    const branding = resolveBranding({
      APP_NAME: 'Acme AI',
      APP_TAGLINE: 'Internal research assistant',
      ASSISTANT_NAME: 'Acme Bot',
      APP_LOGO_URL: 'https://cdn.acme.example/logo.svg',
      APP_ACCENT_COLOR: '#047857',
    })
    expect(branding.appName).toBe('Acme AI')
    expect(branding.tagline).toBe('Internal research assistant')
    expect(branding.assistantName).toBe('Acme Bot')
    expect(branding.logoUrl).toBe('https://cdn.acme.example/logo.svg')
    expect(branding.accent?.hex).toBe('#047857')
  })
})

describe('buildBrandIconSvg', () => {
  it('uses the default spark blue when no accent is provided and the custom hex otherwise', () => {
    expect(buildBrandIconSvg(null)).toContain('fill="#5b7cff"')
    expect(buildBrandIconSvg('#047857')).toContain('fill="#047857"')
    expect(buildBrandIconSvg('not-hex')).toContain('fill="#5b7cff"')
  })
})
