import type { Metadata, Viewport } from 'next'
import { headers } from 'next/headers'

import { Providers } from '@/components/providers'
import { Toaster } from '@/components/ui/toaster'
import { brandingAccentStyle } from '@/lib/branding'
import { getBranding } from '@/server/branding'

import './globals.css'

export async function generateMetadata(): Promise<Metadata> {
  const branding = await getBranding()
  const icons: Metadata['icons'] = branding.logoUrl
    ? {
        icon: branding.logoUrl,
        shortcut: branding.logoUrl,
        apple: branding.logoUrl,
      }
    : branding.accent
      ? {
          icon: { url: '/branding/icon.svg', type: 'image/svg+xml' },
        }
      : undefined

  return {
    title: {
      default: `${branding.appName} — Chat`,
      template: `%s · ${branding.appName}`,
    },
    description:
      'A local-first AI chat workspace with retrieval-augmented answers, chat folders and shareable conversations.',
    robots: { index: false, follow: false },
    ...(icons ? { icons } : {}),
  }
}

export const viewport: Viewport = {
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#fcfcfd' },
    { media: '(prefers-color-scheme: dark)', color: '#0c0e13' },
  ],
  width: 'device-width',
  initialScale: 1,
  // Zoom stays enabled: disabling it fails WCAG 1.4.4.
  maximumScale: 5,
}

export default async function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  // Set by middleware.ts with the Content-Security-Policy; reading it renders
  // every page per request, which a nonce-based policy needs anyway.
  const nonce = (await headers()).get('x-nonce') ?? undefined
  const branding = await getBranding()
  const accentStyle = brandingAccentStyle(branding.accent)
  return (
    // suppressHydrationWarning: next-themes sets the class on <html> before
    // React hydrates, which is a deliberate mismatch.
    <html lang="en" suppressHydrationWarning>
      <body className="min-h-dvh bg-background font-sans text-foreground">
        {accentStyle && <style data-branding-accent="">{accentStyle}</style>}
        <Providers nonce={nonce} branding={branding}>
          {children}
          <Toaster />
        </Providers>
      </body>
    </html>
  )
}
