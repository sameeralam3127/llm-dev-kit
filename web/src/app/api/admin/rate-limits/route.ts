import { NextResponse } from 'next/server'
import { z } from 'zod'

import { parseBody, requireAdmin, withErrorHandling } from '@/server/http'
import { getRuntimeConfig, updateAdminRateLimits } from '@/server/services/admin-service'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const bucketSpecSchema = z.object({
  limit: z.number().int().min(1).max(1_000_000),
  windowSeconds: z.number().int().min(1).max(86_400 * 30),
})

const updateRateLimitsSchema = z.object({
  buckets: z
    .object({
      register: bucketSpecSchema.optional(),
      signIn: bucketSpecSchema.optional(),
      signInFailures: bucketSpecSchema.optional(),
      chat: bucketSpecSchema.optional(),
      ingest: bucketSpecSchema.optional(),
      tokenExchange: bucketSpecSchema.optional(),
    })
    .refine((value) => Object.values(value).some(Boolean), 'Provide at least one bucket'),
})

export const GET = withErrorHandling(async () => {
  await requireAdmin()
  const config = await getRuntimeConfig()
  return NextResponse.json({ data: config.rateLimits })
})

export const PUT = withErrorHandling(async (request: Request) => {
  const admin = await requireAdmin()
  const input = await parseBody(request, updateRateLimitsSchema)
  const updated = await updateAdminRateLimits(admin, input.buckets)
  return NextResponse.json({ data: updated })
})
