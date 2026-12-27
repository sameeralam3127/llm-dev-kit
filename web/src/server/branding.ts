import 'server-only'

import { type Branding, resolveBranding } from '@/lib/branding'
import { getEnv } from '@/lib/env'

/** Reads the validated instance branding from the server environment. */
export function getBranding(): Branding {
  const env = getEnv()
  return resolveBranding(env)
}
