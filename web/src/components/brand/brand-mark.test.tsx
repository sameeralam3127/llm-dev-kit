import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import { BrandMark } from '@/components/brand/brand-mark'
import { BrandingProvider } from '@/components/brand/branding-provider'
import { DEFAULT_BRANDING, resolveAccentTheme } from '@/lib/branding'

afterEach(() => {
  cleanup()
})

describe('BrandMark', () => {
  it('renders the default inline SVG mark when no custom logo or accent is set', () => {
    const { container } = render(<BrandMark />)
    expect(container.querySelector('img')).toBeNull()
    const svg = container.querySelector('svg')
    expect(svg).not.toBeNull()
    expect(svg?.innerHTML).toContain('#5b7cff')
  })

  it('uses hsl(var(--primary)) for the spark when a custom accent is configured', () => {
    const accent = resolveAccentTheme('#047857')
    const { container } = render(
      <BrandingProvider value={{ ...DEFAULT_BRANDING, accent }}>
        <BrandMark />
      </BrandingProvider>,
    )
    const svg = container.querySelector('svg')
    expect(svg?.innerHTML).toContain('hsl(var(--primary))')
  })

  it('renders the custom logo image when logoUrl is configured', () => {
    const { container } = render(
      <BrandingProvider value={{ ...DEFAULT_BRANDING, logoUrl: '/brand/acme.svg' }}>
        <BrandMark size="lg" />
      </BrandingProvider>,
    )
    expect(container.querySelector('svg')).toBeNull()
    const img = container.querySelector('img')
    expect(img).not.toBeNull()
    expect(img?.getAttribute('src')).toBe('/brand/acme.svg')
  })

  it('falls back to the default SVG mark for unsafe logo URLs', () => {
    const { container } = render(
      <BrandingProvider value={{ ...DEFAULT_BRANDING, logoUrl: 'javascript:alert(1)' }}>
        <BrandMark />
      </BrandingProvider>,
    )
    expect(container.querySelector('img')).toBeNull()
    expect(container.querySelector('svg')).not.toBeNull()
  })
})
