'use client'

import * as React from 'react'

import { type Branding, DEFAULT_BRANDING } from '@/lib/branding'

const BrandingContext = React.createContext<Branding>(DEFAULT_BRANDING)

export function BrandingProvider({
  value,
  children,
}: {
  value: Branding
  children: React.ReactNode
}) {
  return <BrandingContext.Provider value={value}>{children}</BrandingContext.Provider>
}

export function useBranding(): Branding {
  return React.useContext(BrandingContext)
}
