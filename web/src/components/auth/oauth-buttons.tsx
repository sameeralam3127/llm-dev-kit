'use client'

import { Building2, Github, Mail } from 'lucide-react'
import { signIn } from 'next-auth/react'
import * as React from 'react'

import { Button } from '@/components/ui/button'

interface OAuthButtonsProps {
  providers: { id: string; name: string }[]
  callbackUrl: string
}

export function OAuthButtons({ providers, callbackUrl }: OAuthButtonsProps) {
  const [pending, setPending] = React.useState(false)
  const [error, setError] = React.useState(false)

  if (providers.length === 0) return null

  const start = async (provider: string) => {
    setPending(true)
    setError(false)
    try {
      await signIn(provider, { callbackUrl })
    } catch {
      setError(true)
    } finally {
      setPending(false)
    }
  }

  return (
    <>
      <div className="space-y-2">
        {providers.map(({ id, name }) => {
          const Icon = id === 'github' ? Github : id === 'google' ? Mail : Building2
          return (
            <Button
              key={id}
              type="button"
              variant="outline"
              className="h-auto min-h-10 w-full gap-2 whitespace-normal py-2"
              disabled={pending}
              onClick={() => start(id)}
            >
              <Icon className="size-4 shrink-0" aria-hidden="true" />
              <span className="min-w-0 break-words">Continue with {name}</span>
            </Button>
          )
        })}
      </div>
      {error && <p role="alert" className="mt-2 text-sm text-destructive">Sign-in could not start. Try again.</p>}

      <div className="relative my-4">
        <div className="absolute inset-0 flex items-center" aria-hidden="true">
          <span className="w-full border-t border-border" />
        </div>
        <div className="relative flex justify-center">
          <span className="bg-card px-2 text-xs uppercase tracking-wide text-muted-foreground">
            or
          </span>
        </div>
      </div>
    </>
  )
}
