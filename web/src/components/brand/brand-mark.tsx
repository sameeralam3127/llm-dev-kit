'use client'

import { useBranding } from '@/components/brand/branding-provider'
import { sanitizeLogoUrl } from '@/lib/branding'
import { cn } from '@/lib/utils'

// Box sizes match the previous tile so surrounding layouts don't shift.
const SIZES = {
  sm: { box: 'size-7', mark: 'size-6' },
  md: { box: 'size-8', mark: 'size-7' },
  lg: { box: 'size-12', mark: 'size-11' },
} as const

interface BrandMarkProps {
  size?: keyof typeof SIZES
  className?: string
}

/**
 * The app's mark: a custom logo when `APP_LOGO_URL` is configured, otherwise
 * the default spark held in brackets. The brackets follow the text colour
 * (dark on light, white on dark); the spark keeps the logo blue unless a
 * custom accent colour is set. Same geometry as `src/app/icon.svg` and
 * `public/brand/logo-mark.svg`. Decorative only.
 */
export function BrandMark({ size = 'md', className }: BrandMarkProps) {
  const { logoUrl, accent } = useBranding()
  const { box, mark } = SIZES[size]
  const safeLogoUrl = logoUrl ? sanitizeLogoUrl(logoUrl) : null

  if (safeLogoUrl) {
    return (
      <span
        aria-hidden="true"
        className={cn('inline-flex shrink-0 items-center justify-center', box, className)}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={safeLogoUrl} alt="" className={cn(mark, 'object-contain')} />
      </span>
    )
  }

  return (
    <span
      aria-hidden="true"
      className={cn('inline-flex shrink-0 items-center justify-center text-foreground', box, className)}
    >
      <svg viewBox="0 0 24 24" fill="none" className={mark}>
        <path
          d="M6.6 1.35H2V22.65H6.6M17.4 1.35H22V22.65H17.4"
          stroke="currentColor"
          strokeWidth="2.7"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M12 5.2C12.8 10.2 13.8 11.2 18.8 12C13.8 12.8 12.8 13.8 12 18.8C11.2 13.8 10.2 12.8 5.2 12C10.2 11.2 11.2 10.2 12 5.2Z"
          fill={accent ? 'hsl(var(--primary))' : '#5b7cff'}
        />
      </svg>
    </span>
  )
}
