import Link from 'next/link'

import { PageBackdrop } from '@/components/brand/page-backdrop'
import { Button } from '@/components/ui/button'
import { ROUTES } from '@/lib/constants'

export default function NotFound() {
  return (
    <div className="chat-ambient relative isolate flex min-h-dvh flex-col items-center justify-center overflow-hidden px-6 py-10 text-center">
      <PageBackdrop />

      <div className="surface-card flex w-full max-w-md animate-rise-in flex-col items-center gap-4 p-8">
        <span className="inline-flex rounded-full border border-border/80 bg-muted/60 px-3 py-1 font-mono text-xs font-medium text-muted-foreground">
          404
        </span>
        <h1 className="text-xl font-semibold tracking-tight">Page not found</h1>
        <p className="max-w-sm text-sm leading-6 text-muted-foreground">
          The page you are looking for does not exist or has moved.
        </p>
        <Button asChild className="mt-1">
          <Link href={ROUTES.home}>Back to chats</Link>
        </Button>
      </div>
    </div>
  )
}
