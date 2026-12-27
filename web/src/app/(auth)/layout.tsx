import { ShieldCheck } from 'lucide-react'

import { BrandMark } from '@/components/brand/brand-mark'
import { PageBackdrop } from '@/components/brand/page-backdrop'
import { getBranding } from '@/server/branding'

export default async function AuthLayout({ children }: { children: React.ReactNode }) {
  const { appName, tagline } = await getBranding()
  return (
    <div className="chat-ambient relative isolate flex min-h-dvh flex-col items-center justify-center overflow-hidden px-4 py-10">
      <PageBackdrop />

      <div className="w-full max-w-sm animate-rise-in">
        <div className="mb-8 flex flex-col items-center text-center">
          <div className="mb-4 inline-flex items-center gap-1.5 rounded-full border border-border/80 bg-card/70 px-3 py-1 text-xs font-medium text-muted-foreground shadow-sm backdrop-blur-md">
            <ShieldCheck className="size-3.5 text-primary/80" aria-hidden="true" />
            Private · Local-first
          </div>
          <BrandMark size="lg" className="mb-4" />
          <h1 className="bg-gradient-to-b from-foreground to-foreground/75 bg-clip-text text-2xl font-semibold tracking-tight text-transparent">
            {appName}
          </h1>
          <p className="mt-1.5 text-sm text-muted-foreground">
            {tagline}
          </p>
        </div>

        {children}
      </div>
    </div>
  )
}
