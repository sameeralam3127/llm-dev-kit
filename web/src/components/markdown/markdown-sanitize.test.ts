import { describe, expect, it } from 'vitest'

import { sanitizeImageUrl, sanitizeUrl } from '@/components/markdown/markdown'

describe('markdown URL sanitization', () => {
  it('allows safe link schemes and same-origin relative paths', () => {
    expect(sanitizeUrl('https://example.com/docs')).toBe('https://example.com/docs')
    expect(sanitizeUrl('http://example.com')).toBe('http://example.com')
    expect(sanitizeUrl('mailto:user@example.com')).toBe('mailto:user@example.com')
    expect(sanitizeUrl('tel:+15551234567')).toBe('tel:+15551234567')
    expect(sanitizeUrl('/docs/guide')).toBe('/docs/guide')
    expect(sanitizeUrl('#section-1')).toBe('#section-1')
  })

  it('rejects protocol-relative, backslash, and dangerous link schemes', () => {
    expect(sanitizeUrl('//evil.example/phish')).toBe('')
    expect(sanitizeUrl('/\\evil.example/phish')).toBe('')
    expect(sanitizeUrl('\\\\evil.example/phish')).toBe('')
    expect(sanitizeUrl('javascript:alert(1)')).toBe('')
    expect(sanitizeUrl('data:text/html,<script>alert(1)</script>')).toBe('')
    expect(sanitizeUrl('  //evil.example  ')).toBe('')
  })

  it('restricts image URLs to http(s) and same-origin relative paths', () => {
    expect(sanitizeImageUrl('https://example.com/pic.png')).toBe('https://example.com/pic.png')
    expect(sanitizeImageUrl('http://example.com/pic.png')).toBe('http://example.com/pic.png')
    expect(sanitizeImageUrl('/images/logo.png')).toBe('/images/logo.png')
    expect(sanitizeImageUrl('//evil.example/pixel.png')).toBe('')
    expect(sanitizeImageUrl('mailto:user@example.com')).toBe('')
    expect(sanitizeImageUrl('tel:+15551234567')).toBe('')
    expect(sanitizeImageUrl('data:image/svg+xml,<svg onload=alert(1)>')).toBe('')
    expect(sanitizeImageUrl('javascript:alert(1)')).toBe('')
  })
})
