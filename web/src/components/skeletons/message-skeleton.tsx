import { Skeleton } from '@/components/ui/skeleton'

function MessageSkeleton({ isUser = false }: { isUser?: boolean }) {
  if (isUser) {
    return (
      <div className="flex items-start justify-end gap-3 px-4 py-3 sm:px-6" aria-hidden="true">
        <div className="flex w-[65%] max-w-md flex-col items-end gap-2 rounded-2xl rounded-br-md border border-border/60 bg-secondary/60 px-4 py-3">
          <Skeleton className="h-3.5 w-full" />
          <Skeleton className="h-3.5 w-2/3" />
        </div>
        <Skeleton className="size-8 shrink-0 rounded-full" />
      </div>
    )
  }

  return (
    <div className="flex gap-3 px-4 py-5 sm:px-6" aria-hidden="true">
      <Skeleton className="size-7 shrink-0 rounded-lg" />
      <div className="min-w-0 flex-1 space-y-2.5 pt-0.5">
        <div className="flex items-center gap-2">
          <Skeleton className="h-3.5 w-20" />
          <Skeleton className="h-4 w-16 rounded-md" />
        </div>
        <Skeleton className="h-3.5 w-full" />
        <Skeleton className="h-3.5 w-[92%]" />
        <Skeleton className="h-3.5 w-[70%]" />
      </div>
    </div>
  )
}

/**
 * One live region announces the whole transcript as loading; the individual
 * blocks are `aria-hidden`, so assistive tech hears one message, not six.
 */
export function MessageListSkeleton() {
  return (
    <div
      className="mx-auto w-full max-w-3xl"
      role="status"
      aria-live="polite"
      aria-busy="true"
    >
      <span className="sr-only">Loading conversation…</span>
      <MessageSkeleton isUser />
      <MessageSkeleton />
      <MessageSkeleton isUser />
      <MessageSkeleton />
    </div>
  )
}
