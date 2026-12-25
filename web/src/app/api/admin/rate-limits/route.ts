import { NextResponse } from 'next/server'

import { rateLimitPatchSchema } from '@/lib/validations/rate-limit'
import { parseBody, requireAdmin, withErrorHandling } from '@/server/http'
import {
  listRateLimits,
  resetRateLimit,
  updateRateLimit,
} from '@/server/services/rate-limit-service'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export const GET = withErrorHandling(async () => {
  await requireAdmin()
  return NextResponse.json({ data: await listRateLimits() })
})

export const PATCH = withErrorHandling(async (request: Request) => {
  const admin = await requireAdmin()
  const input = await parseBody(request, rateLimitPatchSchema)
  if ('reset' in input) {
    return NextResponse.json({ data: await resetRateLimit(admin, input.key) })
  }
  return NextResponse.json({ data: await updateRateLimit(admin, input) })
})
