'use client'

import { AlertTriangle, RotateCw } from 'lucide-react'
import Link from 'next/link'
import { useEffect } from 'react'

import { PageBackdrop } from '@/components/brand/page-backdrop'
import { Button } from '@/components/ui/button'
import { ROUTES } from '@/lib/constants'

/** Route-level boundary: catches anything a page or its children throw. */
export default function AppError({
  error,
  reset,
}: {
  error: Error & { digest?: string }
  reset: () => void
}) {
  useEffect(() => {
    console.error('[app] route error')
  }, [error])
  const digest = typeof error.digest === 'string' && /^\d{1,20}$/.test(error.digest)
    ? error.digest
    : null

  return (
    <div className="chat-ambient relative isolate flex min-h-dvh flex-col items-center justify-center overflow-hidden px-6 py-10 text-center">
      <PageBackdrop />

      <div className="surface-card flex w-full max-w-md animate-rise-in flex-col items-center gap-5 p-8">
        <div className="flex size-12 items-center justify-center rounded-2xl border border-destructive/20 bg-destructive/10 text-destructive">
          <AlertTriangle className="size-6" />
        </div>

        <div>
          <h1 className="text-lg font-semibold tracking-tight">Something went wrong</h1>
          <p className="mt-1.5 text-sm leading-6 text-muted-foreground">
            An unexpected error occurred while loading this page.
          </p>
          {digest && (
            // The digest is the only handle on the server-side stack, which is
            // deliberately not sent to the browser.
            <p className="mt-3 inline-flex rounded-md border border-border/80 bg-muted/60 px-2 py-0.5 font-mono text-xs text-muted-foreground">
              Reference: {digest}
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-center gap-2">
          <Button onClick={reset} className="gap-1.5">
            <RotateCw className="size-4" />
            Try again
          </Button>
          <Button variant="outline" asChild>
            <Link href={ROUTES.home}>Back to chats</Link>
          </Button>
        </div>
      </div>
    </div>
  )
}
